// Tests for the Devereux Slough breach model port (devereux/model.js).
// Run with: node --test tests/devereux-model.test.mjs
// Expected values come from the Python project (devereux-breach/src/forecast.py)
// for the same synthetic inputs, so a drift between the two shows up here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bestScore, breachHours, breachHoursNow, dateRange, forecast, crestFt, stageOutlook, detectMouthEvents, rollingHourly, quickBreach, FIRST_RULE, chanceWithin, breachWindow, levelOf } from "../devereux/model.js";
import { copDailyRain, dayHourKeys, parseCsv, rainSoFar, restOfToday, parseUscrnHourly } from "../netlify/functions/devereux-api.mjs";
import { mrmsLocal, mrmsUrl, pngPixel } from "../netlify/lib/devereux-mrms.mjs";
import { deflateSync } from "node:zlib";

const live = JSON.parse(readFileSync(new URL("../devereux/model-params.json", import.meta.url)));
// the earlier crest-curve hazard, still the fallback when params.best is absent
const params = { ...live, best: undefined, water_balance: { ...live.water_balance, carry: undefined } };
const spec = JSON.parse(readFileSync(new URL("./fixtures/devereux-best-model.json", import.meta.url)));

test("site model reproduces the Python check cases (best_daily.json)", () => {
  assert.equal(live.best.intercept, spec.fit.intercept);
  assert.deepEqual(live.best.coef, spec.fit.coef);
  for (const c of spec.check_cases) {
    const p = bestScore(c, live.best);
    assert.ok(Math.abs(p - c.p) < 5e-6 || Math.abs(p - c.p) / c.p < 1e-3, `${c.date}: ${p} vs ${c.p}`);
  }
  assert.deepEqual(live.levels.map((l) => l.min), spec.levels.map((l) => l.min));
});

test("site model: highest level since closure comes from measured days, then the simulated level", () => {
  const days = dateRange("2026-10-01", "2026-12-10");
  const rain = days.map((d) => ({ date: d, rain_in: d === "2026-12-02" ? 2 : 0, src: "test" }));
  const levelHistory = [{ date: "2026-11-20", ft: 7.9 }, { date: "2026-11-29", ft: 7.2 }];
  const out = forecast({ rain, today: "2026-12-01", closedSince: "2026-11-15", stage0: { date: "2026-11-30", ft: 7.3 }, params: live, levelHistory, showFrom: "2026-11-15" });
  const d1 = out.find((r) => r.date === "2026-12-01");
  assert.equal(d1.max_level_ft, 7.9);
  assert.ok(Math.abs(d1.margin_max_ft - (d1.model_stage_ft - 7.9)) < 1e-9);
  const first = out.find((r) => r.date === "2026-11-15");
  assert.ok(first.margin_max_ft === null || first.margin_max_ft === 0);
  // after the storm lifts the simulated level past 7.9, the next day's max follows it
  const d3 = out.find((r) => r.date === "2026-12-03"), d2 = out.find((r) => r.date === "2026-12-02");
  if (d2.model_stage_ft > 7.9) assert.ok(Math.abs(d3.max_level_ft - d2.model_stage_ft) < 1e-9);
  assert.ok(d2.p > d1.p, "storm day scores higher");
});

test("forecast matches the Python crest-curve model on a synthetic December storm", () => {
  const days = dateRange("2026-10-01", "2026-12-31");
  const storm = { "2026-12-01": 0.8, "2026-12-02": 2.4, "2026-12-03": 0.6 };
  const rain = days.map((d) => ({ date: d, rain_in: storm[d] ?? 0, src: "test" }));
  const args = { rain, today: "2026-12-01", closedSince: "2026-03-07", stage0: { date: "2026-11-20", ft: 8.5 }, params };
  const out = forecast(args);
  // [stage ft, score, crest ft] from WaterBalance.run_from and Unified.prob (src/model.py, src/unified.py)
  const expected = {
    "2026-12-01": [8.791073, 0.000582, 9.714543],
    "2026-12-02": [10.248057, 0.963756, 9.715296],
    "2026-12-03": [11.305315, 0.997933, 9.716036],
    "2026-12-04": [11.537135, 0.996354, 9.716764],
  };
  for (const [date, [stage, p, crest]] of Object.entries(expected)) {
    const r = out.find((x) => x.date === date);
    assert.ok(Math.abs(r.stage_ft - stage) < 1e-4, `${date} stage ${r.stage_ft} vs ${stage}`);
    assert.ok(Math.abs(r.p - p) < 1e-4, `${date} p ${r.p} vs ${p}`);
    assert.ok(Math.abs(r.crest_ft - crest) < 1e-4, `${date} crest ${r.crest_ft} vs ${crest}`);
    assert.equal(r.model, "level + rain");
  }
  assert.equal(out.find((x) => x.date === "2026-12-01").level, "low");
  assert.equal(out.find((x) => x.date === "2026-12-02").level, "likely");
  // a fresh berm can't be lower than the water it held back when it closed
  const fl = forecast({ ...args, closedSince: "2026-11-25", crestFloor: 8.4 });
  assert.equal(fl.find((x) => x.date === "2026-12-01").crest_ft, 8.4);
  // no usable reading: fall back to the rain-only model
  for (const r of forecast({ ...args, stage0: null })) {
    assert.equal(r.p, r.p_rain);
    assert.equal(r.model, "rain only");
  }
});

test("levels: each score maps to the highest level whose cutoff it meets", () => {
  const L = params.levels;
  assert.deepEqual(L.map((l) => l.key), ["low", "watch", "warning", "likely"]);
  assert.equal(levelOf(0, L).key, "low");
  assert.equal(levelOf(L[1].min, L).key, "watch");
  assert.equal(levelOf(0.99, L).key, "likely");
  assert.equal(L[1].caught, params.levels_record.breaches, "Watch caught every recorded breach");
});

// gauge-style hourly map: n hours of day d starting at hour-ending 01:00, each `v` inches
const hoursOf = (d, n, v, from = 1) => Object.fromEntries(dayHourKeys(d).slice(from - 1, from - 1 + n).map((k) => [k, v]));

test("past rain: the gauge first, radar estimate only for hours the gauge lacks", () => {
  const days = ["2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21"];
  const cop = { "2026-11-17": 0, "2026-11-18": 0.27 };
  const crn = { hourly: { ...hoursOf("2026-11-18", 24, 0.0125), ...hoursOf("2026-11-19", 17, 0.1) } };
  // no radar record: gauge alone, gaps stay missing
  let out = copDailyRain(days, cop, crn);
  assert.deepEqual(out.map((r) => r.rain_in), [0, 0.27, 1.7, null, null]);
  assert.equal(out[2].hours, 17);
  assert.equal(out[1].hours, undefined);
  assert.equal(out[3].src, "missing");
  // radar fills the 7 hours of the 19th the gauge lacks (not the 17 it has) and the whole 20th
  const mrms = { hourly: { ...hoursOf("2026-11-19", 24, 0.05), ...hoursOf("2026-11-20", 24, 0.01) } };
  out = copDailyRain(days, cop, crn, mrms);
  assert.deepEqual(out.map((r) => r.rain_in), [0, 0.27, 2.05, 0.24, null]);
  assert.equal(out[2].hours, 17);
  assert.equal(out[2].filled_hours, 7);
  assert.equal(out[2].filled_in, 0.35);
  assert.equal(out[2].gauge_in, 1.7);
  assert.equal(out[2].src, "Coal Oil Point gauge + radar estimate");
  assert.equal(out[3].hours, 0);
  assert.equal(out[3].filled_hours, 24);
  assert.equal(out[3].src, "radar estimate");
  assert.equal(out[1].filled_hours, undefined, "the NCEI daily summary is never mixed with radar");
});

test("gauge hour keys: hour ending 24:00 is the next day's T00:00", () => {
  const k = dayHourKeys("2026-11-30");
  assert.equal(k.length, 24);
  assert.equal(k[0], "2026-11-30T01:00");
  assert.equal(k.at(-1), "2026-12-01T00:00");
});

test("rain so far today: gauge hours, radar after the gauge's last hour", () => {
  const d = "2026-11-23";
  const crn = { hourly: hoursOf(d, 5, 0.1) }; // 01:00 to 05:00
  const mrms = { hourly: hoursOf(d, 9, 0.02) }; // 01:00 to 09:00
  const r = rainSoFar(d, crn, mrms);
  assert.ok(Math.abs(r.so_far_in - (0.5 + 4 * 0.02)) < 1e-9);
  assert.ok(Math.abs(r.filled_in - 0.08) < 1e-9);
  assert.equal(new Date(r.as_of).toISOString(), "2026-11-23T17:00:00.000Z"); // 09:00 PST
  assert.equal(rainSoFar(d, {}, {}).as_of, null);
});

test("MRMS: radar hours keyed like the gauge (UTC-8, hour ending) and scaled", () => {
  const { hourly } = mrmsLocal({ hours: { "2026-11-20T08:00:00.000Z": 0.1, "2026-11-20T09:00:00.000Z": 0 } }, 1.24);
  assert.deepEqual(hourly, { "2026-11-20T00:00": 0.124, "2026-11-20T01:00": 0 });
  assert.equal(mrmsUrl(Date.UTC(2026, 10, 19, 20)),
    "https://noaa-mrms-pds.s3.amazonaws.com/CONUS/MultiSensor_QPE_01H_Pass2_00.00/20261119/MRMS_MultiSensor_QPE_01H_Pass2_00.00_20261119-200000.grib2.gz");
});

test("MRMS: PNG-packed GRIB2 value at a point", () => {
  // 3x2 grid, 16-bit gray PNG, rows filtered with Sub, Up and Paeth
  const W = 3, H = 2, vals = [[0, 10, 20], [300, 65535, 7]];
  const raw = [];
  let prev = new Uint8Array(W * 2);
  vals.forEach((row, r) => {
    const cur = new Uint8Array(row.flatMap((v) => [v >> 8, v & 255]));
    const f = r === 0 ? 1 : 2;
    raw.push(f, ...cur.map((x, i) => (f === 1 ? x - (i >= 2 ? cur[i - 2] : 0) : x - prev[i]) & 255));
    prev = cur;
  });
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, "latin1"); data.copy(b, 8); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 16; ihdr[9] = 0;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(raw))), chunk("IEND", Buffer.alloc(0))]);
  assert.equal(pngPixel(png, 1, 1), 65535);
  assert.equal(pngPixel(png, 0, 2), 20);
  assert.equal(pngPixel(png, 1, 0), 300);
});

test("berm crest rebuilds from c0 toward c_inf", () => {
  const c = params.unified;
  assert.ok(Math.abs(crestFt(0, c) - c.c0) < 1e-9);
  assert.ok(crestFt(30, c) < crestFt(120, c));
  assert.ok(c.c_inf - crestFt(1000, c) < 1e-3);
});

test("CSV parser handles quoted commas and BOM headers", () => {
  const rows = parseCsv('\uFEFFa,b,c\n1,"x, y",3\n');
  assert.deepEqual(rows, [{ a: "1", b: "x, y", c: "3" }]);
});

test("stage outlook: middle line matches the forecast, range brackets it and widens with rain", () => {
  const days = dateRange("2026-10-01", "2026-12-10");
  const storm = { "2026-11-20": 0.4, "2026-12-02": 2.4, "2026-12-03": 0.6 };
  const rain = days.map((d) => ({ date: d, rain_in: storm[d] ?? 0, src: "test" }));
  const args = { rain, today: "2026-12-01", closedSince: "2026-03-07", stage0: { date: "2026-11-15", ft: 6.0 }, params };
  const so = stageOutlook(args);
  const fc = forecast({ ...args, showFrom: "2026-11-15" });
  assert.equal(so[0].phase, "reading");
  assert.equal(so[0].lo, so[0].hi);
  for (const r of so) {
    const f = fc.find((x) => x.date === r.date);
    assert.ok(Math.abs(r.ft - f.stage_ft) < 1e-9, r.date);
    assert.ok(r.lo <= r.ft && r.ft <= r.hi, `${r.date} ${r.lo} ${r.ft} ${r.hi}`);
  }
  const w = (d) => { const r = so.find((x) => x.date === d); return r.hi - r.lo; };
  assert.ok(w("2026-12-04") > w("2026-12-01") + 0.5, "storm widens the range");
  assert.equal(so.find((x) => x.date === "2026-11-20").phase, "estimated");
  assert.equal(so.find((x) => x.date === "2026-12-01").phase, "forecast");
});

test("live-sensor detector: breach on a fast drop, closure when the tide stops", () => {
  const H = 3600000, t0 = Date.UTC(2026, 0, 1);
  const pts = [];
  let h = 0;
  for (; h < 72; h++) pts.push({ t: t0 + h * H, ft: 8 + h * 0.01 });            // closed, rising
  const peak = pts.at(-1).ft;
  for (let k = 1; k <= 4; k++, h++) pts.push({ t: t0 + h * H, ft: peak - k * 0.9 }); // breach: drops 3.6 ft
  for (let k = 0; k < 24 * 5; k++, h++) pts.push({ t: t0 + h * H, ft: 4.5 + 1.2 * Math.sin((2 * Math.PI * k) / 12.42) }); // tidal
  for (let k = 0; k < 24 * 4; k++, h++) pts.push({ t: t0 + h * H, ft: 5.0 + 0.01 * Math.sin(k) });  // closed again, calm
  const ev = detectMouthEvents(pts, "closed");
  assert.deepEqual(ev.map((e) => e.state), ["open", "closed"]);
  assert.equal(ev[0].t, t0 + 71 * H, "breach dated to the last high point");
  // a closed, calm slough never triggers
  assert.deepEqual(detectMouthEvents(pts.slice(0, 72), "closed"), []);
});

test("displayed breach level: young-berm curve, capped at the median past mature breach", () => {
  const days = dateRange("2026-10-01", "2026-12-10");
  const rain = days.map((d) => ({ date: d, rain_in: 0, src: "test" }));
  const BL = params.breach_levels;
  const mature = forecast({ rain, today: "2026-12-01", closedSince: "2026-03-07", stage0: { date: "2026-11-30", ft: 6 }, params });
  for (const r of mature) {
    assert.ok(Math.abs(r.breach_level_ft - BL.mature_median_ft) < 1e-9, "mature berm uses the observed median");
    assert.ok(r.crest_ft > r.breach_level_ft, "model crest sits above the observed median");
    assert.ok(Math.abs(r.below_breach_ft - (r.breach_level_ft - r.stage_ft)) < 1e-9);
  }
  const young = forecast({ rain, today: "2026-12-01", closedSince: "2026-11-25", stage0: { date: "2026-11-30", ft: 6 }, params });
  const y = young.find((r) => r.date === "2026-12-01");
  assert.equal(y.breach_level_ft, y.crest_ft, "young berm follows the rebuilding curve");
  assert.ok(y.breach_level_ft < BL.mature_median_ft);
  assert.ok(BL.mature_min_ft <= BL.mature_median_ft && BL.mature_median_ft <= BL.mature_max_ft);
});

test("48-hour chance combines the two daily chances", () => {
  assert.ok(Math.abs(chanceWithin([0.2, 0.5]) - 0.6) < 1e-12);
  assert.equal(chanceWithin([0, 0]), 0);
});

test("breach window: extrapolates the current rise to the breach-level range", () => {
  const H = 3600000, t0 = Date.UTC(2026, 11, 2, 12);
  const rising = [...Array(7).keys()].map((k) => ({ t: t0 + k * H, ft: 8.0 + 0.1 * k })); // 8.0 -> 8.6 ft, 0.1 ft/h
  const w = breachWindow({ hourly: rising, lo: 9.3, hi: 10.4, nowMs: t0 + 6 * H });
  assert.equal(w.state, "rising");
  assert.ok(Math.abs(w.slope - 0.1) < 1e-9);
  assert.ok(Math.abs(w.start - (t0 + 13 * H)) < 1000, "reaches 9.3 ft 7 hours after 8.6 ft");
  assert.ok(Math.abs(w.end - (t0 + 24 * H)) < 1000);
  const flat = rising.map((h) => ({ ...h, ft: 8.0 }));
  assert.equal(breachWindow({ hourly: flat, lo: 9.3, hi: 10.4, nowMs: t0 + 6 * H }).state, "steady");
  const slow = rising.map((h, k) => ({ ...h, ft: 6.0 + 0.02 * k }));
  assert.equal(breachWindow({ hourly: slow, lo: 9.3, hi: 10.4, nowMs: t0 + 6 * H }).state, "beyond");
  const high = rising.map((h, k) => ({ ...h, ft: 9.4 + 0.05 * k }));
  assert.equal(breachWindow({ hourly: high, lo: 9.3, hi: 10.4, nowMs: t0 + 6 * H }).state, "within");
});

test("a mid-day live reading rolls on to the end of the day with the rain still to come", () => {
  const days = dateRange("2026-10-01", "2026-12-31");
  const storm = { "2026-12-01": 2.0 };
  const rain = days.map((d) => ({ date: d, rain_in: storm[d] ?? 0, src: "test" }));
  const base = { rain, today: "2026-12-01", closedSince: "2026-03-07", params };
  const at = (rest) => stageOutlook({ ...base, stage0: { date: "2026-12-01", ft: 7, rest } });
  const morning = at({ rain_in: 1.8, frac: 0.75 }); // most of the storm still to fall
  const evening = at({ rain_in: 0.1, frac: 0.1 }); // storm nearly over (and in the reading)
  const plain = at(undefined);
  assert.equal(plain[0].ft, 7);
  assert.equal(plain[0].phase, "reading");
  assert.equal(morning[0].phase, "forecast");
  assert.ok(morning[0].ft > evening[0].ft + 0.5, `${morning[0].ft} vs ${evening[0].ft}`);
  assert.ok(Math.abs(evening[0].ft - 7) < 0.2, `evening ${evening[0].ft}`);
  assert.ok(morning[0].hi > morning[0].ft && morning[0].lo < morning[0].ft);
  // the daily score uses the end-of-day level too
  const f = forecast({ ...base, stage0: { date: "2026-12-01", ft: 7, rest: { rain_in: 1.8, frac: 0.75 } } });
  assert.ok(Math.abs(f[0].stage_ft - morning[0].ft) < 1e-9);
});

test("restOfToday sums Open-Meteo hours after the reading, the current hour in part", () => {
  const hourly = {};
  for (let k = 0; k < 24; k++) hourly[`2026-12-01T${String(k).padStart(2, "0")}:00`] = 0.1;
  hourly["2026-12-02T00:00"] = 0.1;
  // 2026-12-01 18:30 PST = 2026-12-02 02:30 UTC: hour 19 counts half, then 20..24 in full
  const r = restOfToday(Date.parse("2026-12-02T02:30:00Z"), "2026-12-01", hourly);
  assert.ok(Math.abs(r.rain_in - 0.55) < 1e-9, String(r.rain_in));
  assert.ok(Math.abs(r.frac - 5.5 / 24) < 1e-9);
  assert.equal(restOfToday(Date.parse("2026-12-02T02:30:00Z"), "2026-12-01", null).rain_in, 0);
});

test("Coal Oil Point hourly feed sums rain by local standard day and skips missing hours", () => {
  const row = (ud, ut, ld, lt, mm) => `53152 ${ud} ${ut} ${ld} ${lt} 3 -119.88 34.41 12.0 12.0 12.5 11.5 ${mm} 0 C`;
  const t = [row("20261119", "0700", "20261118", "2300", "2.5"), row("20261119", "0800", "20261119", "0000", "5.8"),
    row("20261119", "0900", "20261119", "0100", "-9999.0"), row("20261119", "1000", "20261119", "0200", "10.6")].join("\n");
  const r = parseUscrnHourly(t);
  assert.ok(Math.abs(r.daily["2026-11-18"] - 2.5 / 25.4) < 1e-9);
  assert.ok(Math.abs(r.daily["2026-11-19"] - 16.4 / 25.4) < 1e-9);
  assert.equal(r.hours["2026-11-19"], 2);
  assert.equal(r.lastMs, Date.UTC(2026, 10, 19, 10, 0));
  assert.ok(Object.keys(r.hourly).every((k) => /^\d{4}-\d\d-\d\dT\d\d:00$/.test(k)));
});

test("breach hours: the storm's wettest hour plus 3 h, window 2 h before to 3 h after", () => {
  const hrs = [];
  for (let h = 0; h < 30; h++) hrs.push([`${h < 24 ? "2026-12-02" : "2026-12-03"}T${String(h % 24).padStart(2, "0")}:00`, 0]);
  // rain from the hours ending 10:00 to 17:00; the wettest (0.6 in) is the hour ending 13:00
  // and ties with the hour ending 15:00, so the first counts: it starts at 12:00
  for (let h = 10; h <= 17; h++) hrs[h][1] = 0.2;
  hrs[13][1] = 0.6; hrs[15][1] = 0.6;
  hrs[2][1] = 0.05; // an early shower more than 6 dry hours before is its own storm
  const st = breachHours(hrs);
  assert.equal(st.length, 2);
  const big = st[1];
  assert.equal(big.onset, "2026-12-02T10:00");
  assert.equal(big.total_in, 2.4);
  assert.equal(big.peak, "2026-12-02T13:00");
  assert.equal(big.peak_in, 0.6);
  assert.equal(big.predicted, "2026-12-02T15:00");
  assert.equal(big.start, "2026-12-02T13:00");
  assert.equal(big.finish, "2026-12-02T18:00");
  assert.equal(st[0].predicted, "2026-12-02T04:00");
});

test("breach hours: a storm lasts at most 72 h", () => {
  const hrs = [];
  for (let h = 0; h < 100; h++) hrs.push([new Date(Date.UTC(2026, 11, 2, h)).toISOString().slice(0, 13) + ":00", 0.05]);
  hrs[90][1] = 0.4;
  const st = breachHours(hrs);
  assert.equal(st.length, 2);
  assert.equal(st[1].onset, "2026-12-05T00:00");
  assert.equal(st[1].peak, hrs[90][0]);
});

test("same-day response: a storm's rise lands on the rain day, a small carryover the next", () => {
  const days = dateRange("2026-10-01", "2026-12-10");
  const rain = days.map((d) => ({ date: d, rain_in: d === "2026-12-02" ? 1.2 : 0, src: "test" }));
  const out = forecast({ rain, today: "2026-12-01", closedSince: "2026-03-07", stage0: { date: "2026-12-01", ft: 8 }, params: live });
  const at = (d) => out.find((r) => r.date === d).stage_ft;
  const rainDay = at("2026-12-02") - at("2026-12-01"), next = at("2026-12-03") - at("2026-12-02");
  assert.ok(rainDay > 0.4, `rain-day rise ${rainDay}`);
  assert.ok(next < rainDay * 0.25, `next-day gain ${next} vs ${rainDay}`);
});

test("live-sensor detector: storm rule catches a slower breach drop only after rain", () => {
  const H = 3600000, t0 = Date.UTC(2026, 11, 1, 8); // midnight PST
  const pts = [];
  for (let h = 0; h < 30; h++) pts.push({ t: t0 + h * H, ft: 6.0 + Math.min(h, 24) * 0.02 }); // rising in the storm to 6.48
  for (let k = 1; k <= 8; k++) pts.push({ t: t0 + (29 + k) * H, ft: 6.48 - k * 0.15 });       // falls 0.15 ft an hour
  const wet = { "2026-11-30": 0.3, "2026-12-01": 0.6, "2026-12-02": 0 };
  const ev = detectMouthEvents(pts, "closed", wet);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].state, "open");
  assert.equal(ev[0].t, t0 + 29 * H, "dated to the last high point");
  assert.equal(ev[0].rule, "storm");
  assert.ok(ev[0].detected - ev[0].t <= 5 * H);
  // the same fall with no rain is left alone (the fast-drop rule needs 1.5 ft in 6 hours)
  assert.deepEqual(detectMouthEvents(pts, "closed", { "2026-12-01": 0.1 }), []);
  // one bad 5-minute reading barely moves an hour's average, so it isn't a breach
  const five = [];
  for (let k = 0; k < 12 * 30; k++) five.push({ t: t0 + k * 300000, ft: 6.4 + (k === 12 * 29 ? -3 : 0) });
  assert.deepEqual(detectMouthEvents(rollingHourly(five), "closed", wet), []);
});

test("rolling hourly averages: one every 10 minutes, stamped at the window's start", () => {
  const t0 = Date.UTC(2026, 11, 1);
  const five = Array.from({ length: 25 }, (_, k) => ({ t: t0 + k * 300000, ft: k }));
  const r = rollingHourly(five);
  assert.equal(r[0].t, t0);                 // window (t0, t0+60 min]
  assert.equal(r[0].ft, 6.5);               // readings 1..12
  assert.equal(r[1].t - r[0].t, 600000);
  assert.equal(r.at(-1).t, t0 + 60 * 60000);
});

test("quick breach rule: 15-minute averages 0.4 ft below the 3-hour high, in a storm", () => {
  const M = 300000, t0 = Date.UTC(2026, 11, 1, 8), wet = { "2026-12-01": 0.8 };
  const r = [];
  for (let k = 0; k < 36; k++) r.push({ t: t0 + k * M, ft: 7 + k * 0.01 });   // rising to 7.35
  for (let k = 1; k <= 12; k++) r.push({ t: t0 + (35 + k) * M, ft: 7.35 - k * 0.08 });
  const q = quickBreach(r, wet);
  assert.equal(q.t, t0 + 35 * M, "dated to the high point");
  assert.ok(q.detected - q.t <= 40 * 60000);
  assert.equal(quickBreach(r, { "2026-12-01": 0.2 }), null, "not without a storm");
  // one bad reading (-3 ft) moves a 15-minute average only about 1 ft for 15 minutes... but a closed
  // slough on a dry day is never checked, and on a wet day a lone spike is the price of speed
  const calm = Array.from({ length: 60 }, (_, k) => ({ t: t0 + k * M, ft: 7 + 0.005 * Math.sin(k) }));
  assert.equal(quickBreach(calm, wet), null);
});

test("first-of-season rule: a 0.2 ft fall counts only with the slough high", () => {
  const M = 300000, t0 = Date.UTC(2026, 11, 1, 8), wet = { "2026-12-01": 1.2 };
  const fall = (base) => {
    const r = [];
    for (let k = 0; k < 36; k++) r.push({ t: t0 + k * M, ft: base + k * 0.01 });
    for (let k = 1; k <= 8; k++) r.push({ t: t0 + (35 + k) * M, ft: base + 0.35 - k * 0.05 });
    return r;
  };
  const hi = fall(8.8);
  assert.equal(quickBreach(hi, wet), null, "too small for the general quick rule");
  const q = quickBreach(hi, wet, -Infinity, FIRST_RULE);
  assert.equal(q.rule, "first of season");
  assert.ok(q.detected - q.t <= 30 * 60000);
  assert.equal(quickBreach(fall(7.0), wet, -Infinity, FIRST_RULE), null, "not at a low level");
});

test("breach hours: a window that passed with the mouth closed is dropped and the timing reruns", () => {
  const h = (k, v) => [k, v];
  const hourly = [
    h("2026-11-30T18:00", 0.1), h("2026-11-30T19:00", 0.3), h("2026-11-30T20:00", 0.5), h("2026-11-30T21:00", 0.2),
    // the same storm's tail, then a later storm in the forecast
    h("2026-12-01T03:00", 0.05), h("2026-12-01T05:00", 0.12), h("2026-12-01T06:00", 0.04),
    h("2026-12-01T15:00", 0.2), h("2026-12-01T16:00", 0.4),
  ];
  // before the window closes nothing changes
  const before = breachHoursNow(hourly, "2026-11-30T23:30");
  assert.equal(before.missed.length, 0);
  assert.deepEqual(before.storms, breachHours(hourly));
  assert.equal(before.storms[0].predicted, "2026-11-30T22:00");
  // after it closes: the miss is reported, the tail is timed on its own, and only the rain
  // after the missed window counts on Dec 1
  const now = breachHoursNow(hourly, "2026-12-01T03:34");
  assert.equal(now.missed.length, 1);
  assert.equal(now.missed[0].finish, "2026-12-01T01:00");
  assert.equal(now.storms[0].peak, "2026-12-01T05:00");
  assert.equal(now.storms[0].predicted, "2026-12-01T07:00");
  assert.ok(now.storms.every((st) => st.finish > "2026-12-01T03:34"));
  assert.equal(Math.round(now.rainAfter("2026-12-01") * 100) / 100, 0.81);
  assert.equal(Math.round(before.rainAfter("2026-12-01") * 100) / 100, 0.81);
  // once the tail's window has passed too, only the later storm is left
  const late = breachHoursNow(hourly, "2026-12-01T10:30");
  assert.equal(late.missed.length, 2);
  assert.equal(late.storms.length, 1);
  assert.equal(late.storms[0].peak, "2026-12-01T16:00");
  assert.equal(Math.round(late.rainAfter("2026-12-01") * 100) / 100, 0.6);
});

test("forecast: scoreRain rescores a day on the rain still to come and leaves its level alone", () => {
  const rain = dateRange("2026-11-01", "2026-12-05").map((date) => ({ date, rain_in: date === "2026-12-01" ? 1.5 : 0 }));
  const args = { rain, today: "2026-12-01", closedSince: "2026-11-01", stage0: { date: "2026-11-30", ft: 8 }, params: live, showFrom: "2026-12-01" };
  const full = forecast(args).find((r) => r.date === "2026-12-01");
  const left = forecast({ ...args, scoreRain: { "2026-12-01": 0.1 } }).find((r) => r.date === "2026-12-01");
  assert.ok(left.p < full.p);
  assert.equal(left.stage_ft, full.stage_ft);
});

test("breach time is the last peak reading before detection", async () => {
  const { breachPeakTime } = await import("../devereux/model.js");
  const t0 = Date.parse("2026-12-02T00:00:00Z"), M = 300000;
  const lv = [9.67, 9.681, 9.675, 9.681, 9.674, 9.65, 9.5, 9.0];
  const rows = lv.map((ft, i) => ({ t: t0 + i * M, ft }));
  assert.equal(breachPeakTime(rows, t0 + 7 * M), t0 + 3 * M);
  assert.equal(breachPeakTime(rows, t0 + 7 * M, 0.05), t0 + 7 * M); // only the newest reading in a 3-minute window
  assert.equal(breachPeakTime([], t0), null);
});

test("closure outlook reproduces the Python closure model (fixture from the closure study)", async () => {
  const { closureOutlook } = await import("../devereux/model.js");
  const fx = JSON.parse(readFileSync(new URL("./fixtures/devereux-closure-case.json", import.meta.url)));
  const o = closureOutlook({ today: fx.today, rainByDate: fx.rain, highTideByDate: fx.high_tide, C: live.closure });
  for (const k of ["within_3", "within_10"]) assert.ok(Math.abs(o[k] - fx.expected[k]) < 1e-9, `${k}: ${o[k]} vs ${fx.expected[k]}`);
  for (const k of ["p10", "median", "p90"]) assert.equal(o[k], fx.expected[k]);
  // the likeliest window sits on a neap (a local low in the daily high tide)
  const w = o.likeliest;
  assert.ok(w && fx.high_tide[w.neap] <= fx.high_tide[w.from] && fx.high_tide[w.neap] <= fx.high_tide[w.to]);
  // more recent rain lowers today's chance
  const wet = closureOutlook({ today: fx.today, rainByDate: { ...fx.rain, [fx.today]: 2 }, highTideByDate: fx.high_tide, C: live.closure });
  assert.ok(wet.days[0].p < o.days[0].p);
});

test("closure outlook: daily highest predicted tide from NOAA hourly predictions", async () => {
  const { dailyHighs } = await import("../netlify/functions/devereux-api.mjs");
  const h = dailyHighs([{ t: "2026-12-02 00:00", v: "3.1" }, { t: "2026-12-02 07:00", v: "5.4" }, { t: "2026-12-02 19:00", v: "4.9" }, { t: "2026-12-03 08:00", v: "5.6" }, { t: "2026-12-03 09:00", v: "x" }]);
  assert.deepEqual(h, { "2026-12-02": 5.4, "2026-12-03": 5.6 });
});
