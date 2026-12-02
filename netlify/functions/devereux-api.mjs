// Netlify function for the Devereux Slough breach outlook (/devereux/).
// GET /devereux/api/status pulls live data, runs the model in devereux/model.js and
// returns one JSON document for the page. Responses are CDN-cached for 15 minutes;
// each source's last good copy is kept in Netlify Blobs so one outage (NCEI often
// 503s) degrades the page instead of breaking it.
import { inflateRawSync } from "node:zlib";
import { getStore } from "@netlify/blobs";
import { statusToShown } from "../../devereux/datum.js";
import params from "../../devereux/model-params.json" with { type: "json" };
import localEvents from "../../devereux/mouth-events.json" with { type: "json" };
import { FIRST_RULE, addDays, breachHoursNow, breachPeakTime, closureOutlook, dateRange, detectMouthEvents, forecast, iso, quickBreach, rollingHourly, stageOutlook, wyStart } from "../../devereux/model.js";
import { correctedHourly, correction, forecastMaps, latestRun } from "../lib/devereux-gefs.mjs";
import { MRMS_SCALE, mrmsLocal, store as mrmsStore, updateRecord } from "../lib/devereux-mrms.mjs";

const UA = { "User-Agent": "garrettgcraig.com devereux-breach (https://garrettgcraig.com/devereux/)" };
const CCBER_RAW = "https://raw.githubusercontent.com/ccber-restoration/hydrology/HEAD/";
const HORIZON = 10; // forecast days including today
// Backup forecast only (Open-Meteo, when no GEFS run under a day old can be had): rain multiplier
// for a forecast day `lead` days out, 1 today rising linearly to LEAD_MAX on the last day.
const LEAD_MAX = 1.5;
export const leadScale = (lead) => 1 + (LEAD_MAX - 1) * Math.min(1, Math.max(0, lead) / (HORIZON - 1));

// ---------------------------------------------------------------- helpers
async function fetchText(url, ms = 15000) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${r.status} ${url.split("?")[0]}`);
  return r.text();
}

// RFC 4180-ish CSV parser (quoted fields, embedded commas/newlines).
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const header = (rows.shift() || []).map((h) => h.replace(/^﻿/, "").trim());
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

// m/d/yyyy[ ...] -> yyyy-mm-dd
function usDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s || "");
  return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null;
}

// Minimal .xlsx reader: first worksheet as rows of cell values (no dependency).
export function readXlsx(buf) {
  const files = {};
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  let p = buf.readUInt32LE(eocd + 16);
  const n = buf.readUInt16LE(eocd + 10);
  for (let k = 0; k < n; k++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const lstart = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(lstart, lstart + csize);
    files[name] = (method === 8 ? inflateRawSync(raw) : raw).toString("utf8");
    p += 46 + nlen + xlen + clen;
  }
  const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const shared = [...(files["xl/sharedStrings.xml"] || "").matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => decode([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
  const sheet = files["xl/worksheets/sheet1.xml"] || "";
  return [...sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) =>
    [...r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].reduce((row, c) => {
      const col = c[1].split("").reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const v = /<v>([\s\S]*?)<\/v>/.exec(c[3] || "")?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(c[3] || "")?.[1];
      row[col] = v == null ? null : /t="s"/.test(c[2]) ? shared[Number(v)] : decode(v);
      return row;
    }, []));
}

// ---------------------------------------------------------------- sources
async function mouthLog() {
  const r = await fetch(CCBER_RAW + "data/leveloggers/Devereux_Slough_mouth_state.xlsx", { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${r.status} mouth log`);
  const rows = readXlsx(Buffer.from(await r.arrayBuffer()));
  const head = rows.shift().map((h) => String(h || "").trim());
  const iDate = head.indexOf("date"), iState = head.indexOf("mouth_status");
  return rows
    .filter((r) => r[iDate] != null && (r[iState] === "open" || r[iState] === "closed"))
    .map((r) => ({ date: iso(Date.UTC(1899, 11, 30) + Number(r[iDate]) * 86400000), state: r[iState], source: "CCBER mouth log" }));
}

// Weekly staff-gauge water surface elevation at Venoco Bridge (ft NAVD88), from the
// newest CCBER YSI Survey123 export.
async function staffGauge() {
  const list = JSON.parse(await fetchText("https://api.github.com/repos/ccber-restoration/hydrology/contents/data/YSI"));
  const dirs = list.filter((x) => x.type === "dir" && /NCOS_YSI_Water_Quality_Monitoring_\d{4}-\d{2}-\d{2}/.test(x.name)).map((x) => x.name).sort();
  const latest = dirs.at(-1);
  const rows = parseCsv(await fetchText(`${CCBER_RAW}data/YSI/${latest}/NCOS_YSI_Water_Quality_Monitoring_0.csv`));
  const byDate = {};
  for (const r of rows) {
    const ft = Number(r["Water Surface Elevation"]);
    const d = usDate(r["Monitoring Date"]);
    if (r["Site Name"] === "venoco_bridge" && d && ft >= 2 && ft <= 12) byDate[d] = ft;
  }
  return { export: latest, readings: Object.entries(byDate).map(([date, ft]) => ({ date, ft })).sort((a, b) => a.date.localeCompare(b.date)) };
}

// Coal Oil Point USCRN station, hourly (about an hour behind real time). The NCEI daily
// summaries lag by days, so this fills recent days and gives today's rain so far.
// Columns: WBANNO UTC_DATE UTC_TIME LST_DATE LST_TIME ... P_CALC (mm, field 12); -9999 = missing.
export function parseUscrnHourly(text) {
  const daily = {}, hours = {}, hourly = {};
  let lastMs = null;
  for (const line of text.split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f.length < 13 || !/^\d{8}$/.test(f[3])) continue;
    const mm = Number(f[12]);
    if (!Number.isFinite(mm) || mm < 0) continue;
    const d = `${f[3].slice(0, 4)}-${f[3].slice(4, 6)}-${f[3].slice(6, 8)}`;
    daily[d] = (daily[d] || 0) + mm / 25.4;
    hours[d] = (hours[d] || 0) + 1;
    // hour ending at LST_TIME, keyed like Open-Meteo's local hours ("2400" is the next day's 00:00)
    const hh = +f[4].slice(0, 2);
    hourly[hh === 24 ? `${addDays(d, 1)}T00:00` : `${d}T${String(hh).padStart(2, "0")}:00`] = mm / 25.4;
    lastMs = Date.UTC(+f[1].slice(0, 4), +f[1].slice(4, 6) - 1, +f[1].slice(6, 8), +f[2].slice(0, 2), +f[2].slice(2, 4));
  }
  return { daily, hours, hourly, lastMs };
}

// The gauge's hourly keys for local-standard day d: hours ending 01:00 to 24:00 ("24:00" is the
// next day's "T00:00").
export const dayHourKeys = (d) => [...Array.from({ length: 23 }, (_, i) => `${d}T${String(i + 1).padStart(2, "0")}:00`), `${addDays(d, 1)}T00:00`];

// Past days' rain at the Coal Oil Point gauge: the NCEI daily summary, else the station's hourly
// feed. Hours the feed is missing are filled from the radar-and-gauge estimate (NOAA MRMS at the
// gauge, scaled to it; `mrms` = { hourly } with the gauge's keys) and flagged: filled_hours and
// filled_in. `hours` is how many hours the gauge itself has reported when under 24. Missing only
// when neither has any hour.
export function copDailyRain(days, cop, crn, mrms) {
  const r2 = (v) => Math.round(v * 100) / 100;
  return days.map((d) => {
    if (cop?.[d] != null) return { date: d, rain_in: cop[d], src: "Coal Oil Point gauge" };
    let gIn = 0, gN = 0, fIn = 0, fN = 0;
    for (const k of dayHourKeys(d)) {
      const g = crn?.hourly?.[k], m = mrms?.hourly?.[k];
      if (g != null) { gIn += g; gN++; } else if (m != null) { fIn += m; fN++; }
    }
    if (!gN && !fN) return { date: d, rain_in: null, src: "missing" };
    const row = { date: d, rain_in: r2(gIn + fIn), src: fN ? (gN ? "Coal Oil Point gauge + radar estimate" : "radar estimate") : "Coal Oil Point gauge" };
    if (gN < 24) row.hours = gN;
    if (fN) Object.assign(row, { filled_hours: fN, filled_in: r2(fIn), gauge_in: r2(gIn) });
    return row;
  });
}

// Today's rain so far: the gauge's hours, with radar-estimate hours where the gauge has none,
// through the latest hour either covers. as_of is that hour's end (epoch ms), or null.
// Measured rain by Pacific date ({date: inches}) for the days before today, plus today's rain
// so far. rain: copDailyRain() rows; sf: rainSoFar(). Forecast rain is left out.
export function measuredRain(rain, today, sf) {
  const out = {};
  for (const r of rain) if (r.date < today && r.rain_in != null) out[r.date] = r.rain_in;
  out[today] = sf?.so_far_in ?? 0;
  return out;
}

// End of the newest hour (epoch ms) with at least 0.01 in at the Coal Oil Point gauge, or the
// radar estimate for hours the gauge hasn't reported, over today and yesterday; null if none.
export function lastWetHour(today, crn, mrms) {
  let last = null;
  for (const k of [...dayHourKeys(addDays(today, -1)), ...dayHourKeys(today)]) {
    const v = crn?.hourly?.[k] ?? mrms?.hourly?.[k];
    if (v != null && v >= 0.01) last = Date.parse(`${k}:00Z`) + 8 * 3600000;
  }
  return last;
}

export function rainSoFar(today, crn, mrms) {
  let soFar = 0, filled = 0, filledHours = 0, asOf = null;
  for (const k of dayHourKeys(today)) {
    const g = crn?.hourly?.[k], m = mrms?.hourly?.[k];
    if (g == null && m == null) continue;
    if (g != null) soFar += g; else { soFar += m; filled += m; filledHours++; }
    asOf = Date.parse(`${k}:00Z`) + 8 * 3600000; // local standard time is UTC-8
  }
  return { so_far_in: soFar, filled_in: filled, filled_hours: filledHours, as_of: asOf };
}

async function uscrn(today) {
  const years = [...new Set([addDays(today, -21).slice(0, 4), today.slice(0, 4)])];
  const out = { daily: {}, hours: {}, hourly: {}, lastMs: null };
  for (const y of years) {
    const r = parseUscrnHourly(await fetchText(`https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/${y}/CRNH0203-${y}-CA_Santa_Barbara_11_W.txt`, 20000));
    Object.assign(out.daily, r.daily); Object.assign(out.hours, r.hours); Object.assign(out.hourly, r.hourly);
    if (r.lastMs != null) out.lastMs = Math.max(out.lastMs ?? 0, r.lastMs);
  }
  if (out.lastMs == null) throw new Error("no USCRN hours");
  return out;
}

async function copGauge(start, end) {
  const url = "https://www.ncei.noaa.gov/access/services/data/v1?dataset=daily-summaries&stations=USW00053152"
    + `&startDate=${start}&endDate=${end}&dataTypes=PRCP&units=standard&format=csv`;
  const out = {};
  for (const r of parseCsv(await fetchText(url, 10000))) {
    const v = Number(r.PRCP);
    if (r.DATE && r.PRCP !== "" && Number.isFinite(v)) out[r.DATE] = v;
  }
  return out;
}

// Forecast grid points across the Devereux Creek watershed, from the slough up through
// the Ellwood mesa and Goleta foothill reaches; the forecast is their mean so a cell
// that misses a band of rain doesn't stand in for the whole catchment.
export const WATERSHED = [
  [34.415, -119.876], // slough
  [34.428, -119.880], // lower creek, Ellwood mesa
  [34.440, -119.884], // middle reaches, north of Hollister
  [34.452, -119.888], // upper reaches, foothills
  [34.435, -119.900], // western tributary, Ellwood
];

// Average per-point series key by key, skipping missing values.
export function meanSeries(list) {
  const acc = {};
  for (const m of list) for (const [k, v] of Object.entries(m)) {
    if (v == null || !Number.isFinite(v)) continue;
    (acc[k] ||= []).push(v);
  }
  return Object.fromEntries(Object.entries(acc).map(([k, vs]) => [k, Math.round(vs.reduce((x, y) => x + y, 0) / vs.length * 1000) / 1000]));
}

// Forecast rain: the newest NOAA GEFS ensemble-mean run, corrected to the Coal Oil Point gauge
// (netlify/lib/devereux-gefs.mjs). Runs come every 6 hours; the hourly scheduled function
// devereux-gefs.mjs saves each new one, and this fetches it itself if that hasn't happened yet.
async function gefsForecast(blobs, nowMs) {
  const run = await latestRun({ now: nowMs, blobs });
  if (!run) throw new Error("no GEFS run");
  if (nowMs - Date.parse(run.init) > 30 * 3600000) throw new Error(`GEFS run ${run.init} is over 30 hours old`);
  const corr = await correction(blobs);
  return { ...forecastMaps(correctedHourly(run, corr)), run: run.init, available_at: run.available_at,
    correction: { kind: corr.kind, params: corr[corr.kind], source: corr.source, fitted_at: corr.fitted_at ?? null } };
}

// Backup forecast: daily forecast rain, plus hourly for the rest of today (local "YYYY-MM-DDTHH:00" keys), so a
// forecast starting from a mid-day live reading still counts the rain to come that day.
async function openMeteo() {
  const lat = WATERSHED.map((p) => p[0]).join(","), lon = WATERSHED.map((p) => p[1]).join(",");
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=precipitation_sum`
    + `&hourly=precipitation&precipitation_unit=inch&timezone=America%2FLos_Angeles&forecast_days=${HORIZON}`;
  const raw = JSON.parse(await fetchText(url));
  const pts = Array.isArray(raw) ? raw : [raw];
  return {
    daily: meanSeries(pts.map((j) => Object.fromEntries(j.daily.time.map((d, i) => [d, j.daily.precipitation_sum[i]])))),
    hourly: meanSeries(pts.map((j) => Object.fromEntries((j.hourly?.time || []).map((t, i) => [t, j.hourly.precipitation[i]])))),
    points: pts.length,
  };
}

const NOAA = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?station=9411340&datum=NAVD&units=english"
  + "&time_zone=lst_ldt&format=json&application=garrettgcraig_devereux";

async function tides(today) {
  const ymd = (d) => d.replaceAll("-", "");
  const [obs, pred, hilo] = await Promise.all([
    fetchText(`${NOAA}&product=water_level&range=72`),
    fetchText(`${NOAA}&product=predictions&interval=h&begin_date=${ymd(addDays(today, -3))}&end_date=${ymd(addDays(today, HORIZON))}`), // out to the end of the rain/level forecast
    fetchText(`${NOAA}&product=predictions&interval=hilo&begin_date=${ymd(today)}&end_date=${ymd(addDays(today, 3))}`),
  ]).then((t) => t.map((x) => JSON.parse(x)));
  const pick = (arr, every = 1) => (arr || []).filter((_, i) => i % every === 0).map((x) => ({ t: x.t, ft: Number(x.v), type: x.type }));
  return { observed: pick(obs.data, 5), predicted: pick(pred.predictions), hilo: pick(hilo.predictions) };
}

// Highest predicted tide of each Pacific day from today out to the closure outlook's horizon,
// from NOAA's hourly predictions (the closure model was fit on the hourly maximum). Kept in a blob
// and fetched again once a day.
export function dailyHighs(predictions) {
  const highs = {};
  for (const x of predictions || []) {
    const d = x.t.slice(0, 10), v = Number(x.v);
    if (Number.isFinite(v) && !(highs[d] >= v)) highs[d] = v;
  }
  return highs;
}
async function tideHighs(today, days, blobs) {
  const cached = blobs ? await blobs.get("tide-highs", { type: "json" }).catch(() => null) : null;
  if (cached?.made === today && cached.days >= days) return cached.highs;
  const ymd = (d) => d.replaceAll("-", "");
  const j = JSON.parse(await fetchText(`${NOAA}&product=predictions&interval=h&begin_date=${ymd(today)}&end_date=${ymd(addDays(today, days))}`, 20000));
  const highs = dailyHighs(j.predictions);
  if (!Object.keys(highs).length) throw new Error("no tide predictions");
  if (blobs) await blobs.setJSON("tide-highs", { made: today, days, highs }).catch(() => {});
  return highs;
}

// Nearest wave buoy that is reporting: CDIP 107 Goleta Point (NDBC 46216, about 3 mi
// offshore of the slough), then NDBC 46053 East Santa Barbara (in the channel), then
// 46218 Harvest (off Point Conception, open-ocean swell). NTBC1 is the Santa Barbara
// tide-gauge weather station and has no wave sensor.
const BUOYS = [["46216", "CDIP 107 Goleta Point"], ["46053", "NDBC 46053 East Santa Barbara"], ["46218", "NDBC 46218 Harvest"]];
async function waves() {
  let lastErr;
  for (const [id, name] of BUOYS) {
    try {
      const w = await buoy(id, name);
      if (w.series.length) return w;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("no wave buoy reporting");
}
async function buoy(id, name) {
  const lines = (await fetchText(`https://www.ndbc.noaa.gov/data/realtime2/${id}.txt`)).split("\n").filter((l) => l && !l.startsWith("#"));
  const rows = lines.map((l) => l.trim().split(/\s+/)).map((f) => ({
    t: `${f[0]}-${f[1]}-${f[2]}T${f[3]}:${f[4]}:00Z`,
    hs_ft: f[8] === "MM" ? null : Number(f[8]) * 3.28084,
    period_s: f[9] === "MM" ? null : Number(f[9]),
    dir_deg: f[11] === "MM" ? null : Number(f[11]),
  })).filter((r) => r.hs_ft != null);
  const cutoff = Date.now() - 72 * 3600000;
  return { station: name, series: rows.filter((r) => Date.parse(r.t) >= cutoff).reverse(), latest: rows[0] || null };
}

// Real-time water level (UC Davis Coastal Oceanography Group / California State Parks,
// Onset HOBO RX2100), from the public LI-COR Cloud dashboard embedded on
// coastalocean.ucdavis.edu. Meters NAVD88; shifted onto the staff-gauge datum the model
// uses (params.licor_offset_ft, -0.21 ft from overlap with the staff gauge and CCBER loggers).
const LICOR_URL = "https://www.licor.cloud/api/v2/timeseriesdata";
export async function sensor(days = 120, minutes = 60) {
  const DAY = 86400000, end = Date.now(), rows = [];
  for (let t0 = end - days * DAY; t0 < end; t0 += 60 * DAY) {
    const body = {
      channels: [{ channelUUID: "0942b00d-ca65-460d-9b34-8ca6f3912883", channelType: "dataChannel",
        metricName: "com.onset.sensordata.waterlevel_si", aggregationInterval: { value: minutes, unit: "minutes" },
        aggregationFunction: "avg", limit: 10000 }],
      time: { absolute: { from: t0, to: Math.min(t0 + 60 * DAY, end) } },
      dashboardUUID: "cd5b1933-9022-44e4-a3c8-f4cfcc2a3433",
    };
    const r = await fetch(LICOR_URL, { method: "POST", headers: { ...UA, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`${r.status} LI-COR`);
    rows.push(...((await r.json())?.value?.records?.[0]?.datum?.valid || []));
  }
  const seen = new Set();
  return rows.filter(([t]) => !seen.has(t) && seen.add(t)).sort((a, b) => a[0] - b[0])
    .map(([t, m]) => ({ t, ft: m * 3.28084 + params.licor_offset_ft }));
}

// Forecast rain still to fall today after a reading at epoch ms `t`, and the share of the
// day left. Hourly keys are Pacific local hours; the reading's hour counts in proportion.
export function restOfToday(t, today, hourly) {
  const local = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t));
  const [hh, mm] = local.split(":").map(Number);
  const h = hh + mm / 60;
  // Open-Meteo's hourly value at local hour k is the rain over the hour ending then (k-1 to k),
  // so the rest of the day is hours floor(h)+1 .. 24 (24 = tomorrow's 00:00), the first in part.
  let rain = 0;
  for (let k = Math.floor(h) + 1; k <= 24; k++) {
    const key = k < 24 ? `${today}T${String(k).padStart(2, "0")}:00` : `${addDays(today, 1)}T00:00`;
    const v = hourly?.[key];
    if (v == null) continue;
    rain += k === Math.floor(h) + 1 ? v * (k - h) : v;
  }
  return { rain_in: hourly ? rain : 0, frac: (24 - h) / 24 };
}

// Pacific wall-clock time "YYYY-MM-DDTHH:MM", comparable with the breach-hour keys
export const localClock = (ms) => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  .format(new Date(ms)).replace(" ", "T");

const pacificDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(ms));

// ---------------------------------------------------------------- assembly
function store() {
  try { return getStore({ name: "devereux" }); } catch { return null; }
}

// Run a source; on success save it, on failure fall back to the last good copy.
async function withFallback(name, fn, blobs, status) {
  try {
    const v = await fn();
    status[name] = { ok: true, at: new Date().toISOString() };
    if (blobs) await blobs.setJSON(`last-${name}`, { at: new Date().toISOString(), v }).catch(() => {});
    return v;
  } catch (e) {
    const last = blobs ? await blobs.get(`last-${name}`, { type: "json" }).catch(() => null) : null;
    status[name] = { ok: false, error: String(e.message || e), stale_from: last?.at ?? null };
    return last?.v ?? null;
  }
}

// The saved radar-and-gauge record (devereux-mrms.mjs keeps it current every hour). If that
// hasn't run for 2 hours, catch up on the newest few hours here.
async function radarRecord(nowMs, status) {
  try {
    const blobs = mrmsStore();
    let rec = blobs ? await blobs.get("mrms-hourly", { type: "json" }).catch(() => null) : null;
    if (!rec || nowMs - Date.parse(rec.updated_at) > 2 * 3600000) {
      rec = (await updateRecord({ now: nowMs, blobs, maxFetch: 8, budgetMs: 6000 })).rec;
    }
    status.radar = { ok: true, at: rec.updated_at, hours: Object.keys(rec.hours).length, scale: MRMS_SCALE };
    return rec;
  } catch (e) {
    status.radar = { ok: false, error: String(e.message || e) };
    return null;
  }
}

export async function buildStatus(now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
  const start = wyStart(addDays(today, -120)); // full water year(s) for season-to-date rain
  const yesterday = addDays(today, -1);
  const blobs = store();
  const status = {};
  const warnings0 = [];
  const [log, staff, cop, gefs, tide, wave, live, live5, crn, mrmsRec] = await Promise.all([
    withFallback("mouth_log", mouthLog, blobs, status),
    withFallback("staff_gauge", staffGauge, blobs, status),
    withFallback("cop_gauge", () => copGauge(start, yesterday), blobs, status),
    gefsForecast(blobs, now.getTime()).then((v) => { status.gefs = { ok: true, at: new Date().toISOString(), run: v.run }; return v; })
      .catch((e) => { status.gefs = { ok: false, error: String(e.message || e) }; return null; }),
    withFallback("tides", () => tides(today), blobs, status),
    withFallback("waves", waves, blobs, status),
    withFallback("live_sensor", () => sensor(120), blobs, status),
    // newest 5-minute readings (the sensor's native interval) for the "now" value
    sensor(0.25, 5).catch(() => []),
    withFallback("cop_hourly", () => uscrn(today), blobs, status),
    radarRecord(now.getTime(), status),
  ]);
  const mrms = mrmsLocal(mrmsRec);
  // GEFS is the forecast; Open-Meteo only stands in when no GEFS run under 30 hours old can be had
  const om = gefs || await withFallback("open_meteo", openMeteo, blobs, status);
  const fcLabel = gefs ? "forecast (NOAA GEFS, corrected to the Coal Oil Point gauge)" : "forecast (Open-Meteo, backup)";
  if (!gefs) warnings0.push("The NOAA GEFS forecast couldn't be loaded, so this outlook uses the backup forecast (Open-Meteo).");

  const warnings = [...warnings0];

  // Rain: the Coal Oil Point gauge alone before today, Open-Meteo from today on.
  const rain = copDailyRain(dateRange(start, yesterday), cop, crn, mrms);
  const omDaily = om?.daily ?? om; // older cached copies are the daily map alone
  for (const d of dateRange(today, addDays(today, HORIZON - 1))) {
    rain.push({ date: d, rain_in: omDaily?.[d] ?? null, src: omDaily?.[d] == null ? "missing" : fcLabel });
  }
  // Today: rain measured so far (the Coal Oil Point gauge, with the radar estimate for hours it
  // hasn't reported) plus only the forecast hours after the latest measured hour, so rain that has
  // already stopped isn't counted as coming. Until an hour of today is measured, today is the
  // forecast alone.
  const sf = rainSoFar(today, crn, mrms);
  if (sf.as_of != null && pacificDate(sf.as_of - 1) === today && om?.hourly) {
    const left = restOfToday(sf.as_of, today, om.hourly).rain_in;
    const r0 = rain.find((r) => r.date === today);
    Object.assign(r0, { rain_in: sf.so_far_in + left, so_far_in: sf.so_far_in, rest_in: left, so_far_as_of: new Date(sf.as_of).toISOString(),
      src: sf.filled_hours ? "so far (Coal Oil Point gauge and radar estimate) + forecast for the hours left" : "so far (Coal Oil Point gauge) + forecast for the hours left",
      ...(sf.filled_hours ? { so_far_filled_in: Math.round(sf.filled_in * 100) / 100 } : {}) });
  }
  const missing = rain.filter((r) => r.rain_in == null && r.date >= addDays(today, -30)).length;
  if (missing) warnings.push(`${missing} recent or forecast days have no Coal Oil Point rain data and are treated as dry.`);

  // Mouth state: CCBER's log and the site's own event list, plus openings/closings the
  // live sensor shows after the last logged event (CCBER's log can lag by days).
  const events = [...(log || []), ...localEvents.events.map((e) => ({ ...e, source: e.source || "site log" }))]
    .sort((a, b) => a.date.localeCompare(b.date));
  const hourly = live || [];
  if (hourly.length && events.length) {
    const firstDay = pacificDate(hourly[0].t);
    const startState = events.filter((e) => e.date <= firstDay).at(-1)?.state || "closed";
    const lastLogged = events.at(-1);
    let state = lastLogged.state;
    // measured rain by day (the breach rule for a storm needs it), today so far
    const measured = measuredRain(rain, today, sf);
    // complete hourly averages, then hour-long averages of the 5-minute readings every 10
    // minutes after that, so a breach shows within minutes of the hour it needs
    const done = hourly.filter((h) => !live5.length || h.t + 3600000 <= live5.at(-1).t);
    const lastDone = done.at(-1)?.t ?? -Infinity;
    const series = [...done, ...rollingHourly(live5).filter((h) => h.t > lastDone)];
    for (const e of detectMouthEvents(series, startState, measured)) {
      const date = pacificDate(e.t);
      if (date <= lastLogged.date || e.state === state) continue;
      // hourly averages are stamped at their start, so the reading that showed it came an hour later
      events.push({ date, state: e.state, source: "live water-level sensor", time: new Date(e.t).toISOString(), detected_at: new Date(e.detected + 3600000).toISOString() });
      state = e.state;
    }
    // the quick rule on the newest 5-minute readings catches a breach sooner than hourly averages
    const lastEv = events.at(-1);
    if (state === "closed" && live5.length) {
      const after = Math.max(lastEv.time ? Date.parse(lastEv.time) : 0, Date.parse(`${lastEv.date}T00:00:00-08:00`));
      const first = !events.some((e) => e.state === "open" && e.date >= wyStart(today));
      const q = [quickBreach(live5, measured, after), first ? quickBreach(live5, measured, after, FIRST_RULE) : null]
        .filter(Boolean).sort((a, b) => a.detected - b.detected)[0];
      const date = q && pacificDate(q.t);
      if (q && date >= lastLogged.date) events.push({ date, state: "open", source: "live water-level sensor", time: new Date(q.t).toISOString(), detected_at: new Date(q.detected).toISOString() });
    }
  }
  // A breach the sensor found is dated to the slough's peak just before the fall, from the
  // 5-minute readings (the event log keeps them past the 6 hours the live read covers).
  const opened = events.at(-1);
  if (opened?.state === "open" && opened.source === "live water-level sensor" && opened.detected_at) {
    const det = Date.parse(opened.detected_at);
    const days = [...new Set([pacificDate(det - 12 * 3600000), pacificDate(det)])];
    const logged = await Promise.all(days.map((d) => blobs?.get(`event-log/level5/${d}`, { type: "json" }).catch(() => null)));
    const rows = new Map(logged.flatMap((j) => j?.readings || []));
    for (const r of live5 || []) rows.set(r.t, r.ft);
    const t = breachPeakTime([...rows].map(([t, ft]) => ({ t, ft })), det);
    if (t != null) { opened.time = new Date(t).toISOString(); opened.date = pacificDate(t); }
  }
  const last = events.at(-1);
  if (!last) warnings.push("No mouth-state record could be loaded.");

  const readings = staff?.readings || [];
  // Daily means from the live sensor; the latest complete day (>= 12 hourly values)
  // beats the weekly staff gauge as the starting level.
  const sensorDaily = {};
  for (const h of hourly) { const d = pacificDate(h.t); (sensorDaily[d] ||= []).push(h.ft); }
  const sensorDays = Object.entries(sensorDaily).filter(([d, v]) => d < today && v.length >= 12)
    .map(([date, v]) => ({ date, ft: v.reduce((a, b) => a + b, 0) / v.length, src: "live sensor" }));
  const manualLatest = readings.filter((r) => r.date <= today && r.date >= start).at(-1) || null;
  // The forecast starts from the newest live reading when it is under 3 hours old (so it
  // moves with the sensor through the day), else the latest complete sensor day.
  const nowRead = (live5 || []).at(-1) || hourly.at(-1) || null;
  const liveNow = nowRead && now.getTime() - nowRead.t < 3 * 3600000 && pacificDate(nowRead.t) === today
    ? { date: today, ft: nowRead.ft, t: nowRead.t, src: "live sensor, latest reading", rest: restOfToday(nowRead.t, today, om?.hourly) } : null;
  const sensorLatest = liveNow || sensorDays.filter((r) => daysSince(r.date, today) <= 3).at(-1) || null;
  const latest = sensorLatest || (manualLatest && { ...manualLatest, src: "staff gauge" });
  const mouthOpen = last?.state === "open";
  // A reading only counts if no breach happened after it (the slough drains when the
  // mouth opens) and it is at most 45 days old; otherwise use the rain model alone.
  const lastOpen = events.filter((e) => e.state === "open").at(-1)?.date;
  const stale = latest && daysSince(latest.date, today) > 45;
  const preBreach = latest && lastOpen && latest.date < lastOpen;
  // a reading from before the berm closed is tidal and doesn't carry into the closure
  const preClosure = latest && last && !mouthOpen && latest.date < last.date;
  const stage0 = latest && !stale && !preBreach && !preClosure ? latest : null;
  // crest floor: the highest measured level in the first 3 days after the latest closure
  let crestFloor = null;
  if (last && !mouthOpen) {
    const lv = [...sensorDays, ...readings.map((r) => ({ ...r, src: "staff gauge" }))]
      .filter((r) => r.date >= last.date && r.date <= addDays(last.date, 2) && r.date < today);
    if (lv.length) crestFloor = Math.max(...lv.map((r) => r.ft));
  }
  // measured daily means since the closure (live sensor, staff gauge where the sensor has none),
  // for the model's highest-level-since-closure input
  const levelHistory = [];
  if (last && !mouthOpen) {
    const byDate = new Map(readings.filter((r) => r.date >= last.date && r.date < today).map((r) => [r.date, r.ft]));
    for (const r of sensorDays) if (r.date >= last.date) byDate.set(r.date, r.ft);
    for (const [date, ft] of [...byDate].sort()) levelHistory.push({ date, ft });
  }
  let outlook = [];
  let stageSeries = [];
  // Mouth open: no breach scores. The days ahead carry the rain only and are marked tidal,
  // until the live sensor (or the log) shows the mouth has closed again.
  if (last && mouthOpen) {
    outlook = rain.filter((r) => r.date >= today).map((r) => ({ date: r.date, rain_in: r.rain_in, observed: false, tidal: true,
      ...(r.so_far_in != null ? { so_far_in: r.so_far_in, rest_in: r.rest_in, so_far_as_of: r.so_far_as_of, so_far_src: r.src } : {}) }));
  }
  if (last && !mouthOpen) {
    outlook = forecast({ rain, today, closedSince: last.date, stage0, params, crestFloor, levelHistory, showFrom: addDays(today, -14) });
    // Backup forecast only: Open-Meteo has no measured correction, so each future day is also
    // scored with its forecast rain scaled up by leadScale (1 today to LEAD_MAX on the last day)
    // and the stated level is the higher of the two. The GEFS forecast is already corrected.
    const lib = gefs ? [] : forecast({ rain: rain.map((r) => (r.date > today && r.rain_in != null ? { ...r, rain_in: r.rain_in * leadScale(daysSince(today, r.date)) } : r)),
      today, closedSince: last.date, stage0, params, crestFloor, levelHistory, showFrom: today });
    const libBy = Object.fromEntries(lib.map((r) => [r.date, r]));
    outlook = outlook.map((r) => {
      const l = libBy[r.date];
      if (!l || r.date <= today || !(l.p > r.p)) return r;
      return { ...r, p_central: r.p, p: l.p, level: l.level, alert: l.alert, lead_scale: leadScale(daysSince(today, r.date)) };
    });
    // Likely and Imminent days: the most likely breach hours, from hourly rain (Coal Oil Point
    // gauge for hours already measured, the watershed forecast after that)
    const hr = new Map();
    if (om?.hourly) for (const [k, v] of Object.entries(om.hourly)) hr.set(k, v);
    // radar estimate first, so the gauge's own hours replace it
    for (const src of [mrms.hourly, crn?.hourly]) if (src) for (const [k, v] of Object.entries(src)) if (k >= `${addDays(today, -3)}T00:00`) hr.set(k, v);
    // A window that has closed with the mouth still shut is a miss: drop it, rerun the timing on
    // the rain after it, and rescore today on only the rain that can still push (breachHoursNow).
    const { storms, missed, rainAfter } = breachHoursNow([...hr].sort((a, b) => (a[0] < b[0] ? -1 : 1)), localClock(now.getTime()));
    const missToday = missed.filter((st) => st.finish.slice(0, 10) === today).at(-1);
    if (missToday) {
      const left = Math.round(rainAfter(today) * 100) / 100;
      const re = forecast({ rain, today, closedSince: last.date, stage0, params, crestFloor, levelHistory, showFrom: today, scoreRain: { [today]: left } })
        .find((r) => r.date === today);
      outlook = outlook.map((r) => (r.date !== today || !re ? r : {
        ...r, p: Math.min(r.p, re.p), level: re.p < r.p ? re.level : r.level, alert: re.p < r.p ? re.alert : r.alert,
        p_before_miss: r.p, missed_window: missToday, rain_after_miss_in: left,
      }));
    }
    outlook = outlook.map((r) => {
      if (r.date < today || !["warning", "likely"].includes(r.level)) return r;
      const onDay = storms.filter((st) => st.predicted.slice(0, 10) === r.date);
      // otherwise the storm with the most rain that day's score counts on
      const st = onDay.at(-1) || storms.filter((x) => x.onset.slice(0, 10) <= r.date && x.end.slice(0, 10) >= r.date).sort((a, b) => b.total_in - a.total_in)[0];
      return st ? { ...r, breach_window: st } : r;
    });
    const tr = rain.find((x) => x.date === today);
    if (tr?.so_far_in != null) outlook = outlook.map((r) => (r.date === today ? { ...r, so_far_in: tr.so_far_in, rest_in: tr.rest_in, so_far_as_of: tr.so_far_as_of, so_far_src: tr.src } : r));
    if (stage0) {
      // level (with range) and crest from the latest reading on, for the level chart
      const bl = Object.fromEntries(forecast({ rain, today, closedSince: last.date, stage0, params, crestFloor, levelHistory, showFrom: stage0.date })
        .map((r) => [r.date, r.breach_level_ft]));
      stageSeries = stageOutlook({ rain, today, closedSince: last.date, stage0, params })
        .map((r) => ({ ...r, breach_level_ft: bl[r.date] ?? null }));
      if (daysSince(stage0.date, today) > 21) warnings.push("The latest slough-level reading is more than three weeks old, so the level is less certain.");
    } else {
      warnings.push(preBreach || preClosure
        ? "No slough-level reading since the mouth closed, so the outlook uses rain alone."
        : "No slough-level reading in the last 45 days, so the outlook uses rain alone.");
    }
    if (!sensorLatest && hourly.length === 0) {
      warnings.push("The live water-level sensor is not reporting; the level comes from the weekly staff gauge.");
    }
  }
  // Mouth open: when it is likely to close again (params.closure). Measured rain up to today,
  // the forecast after, and the month's typical rain past the forecast's last day.
  let closure = null;
  if (last && mouthOpen && params.closure) {
    const highs = await withFallback("tide_highs", () => tideHighs(today, params.closure.horizon_days, blobs), blobs, status);
    if (highs) {
      const rainByDate = {};
      for (const r of rain) if (r.date < today || r.rain_in != null) rainByDate[r.date] = r.rain_in ?? 0;
      closure = closureOutlook({ today, rainByDate, highTideByDate: highs, C: params.closure });
      if (closure) closure.opened = last.date;
    }
  }
  const todayRow = outlook.find((r) => r.date === today) || null;
  const ahead = outlook.filter((r) => r.date >= today);
  const peak = ahead.reduce((m, r) => (r.p > (m?.p ?? -1) ? r : m), null);
  // Same score if forecast rain runs heavy (the top rain scenario behind the level chart's
  // range, 1.5x). Shown beside the dial; alerts and the headline level stay on the central
  // forecast, which is what the levels were tested on.
  let peakHeavy = null;
  if (last && !mouthOpen && stage0) {
    const k = params.rain_scenarios?.[1] ?? 1.5;
    const rainHi = rain.map((r) => (r.date >= today && r.rain_in != null ? { ...r, rain_in: r.rain_in * k } : r));
    const s0 = stage0.rest ? { ...stage0, rest: { ...stage0.rest, rain_in: stage0.rest.rain_in * k } } : stage0;
    peakHeavy = forecast({ rain: rainHi, today, closedSince: last.date, stage0: s0, params, crestFloor, levelHistory, showFrom: today })
      .reduce((m, r) => (r.p > (m?.p ?? -1) ? r : m), null);
    if (peakHeavy) peakHeavy = { date: peakHeavy.date, p: peakHeavy.p, stage_ft: peakHeavy.stage_ft, rain_in: peakHeavy.rain_in, scale: k };
  }

  return {
    generated_at: now.toISOString(),
    today,
    mouth: last ? {
      state: last.state, since: last.date, days: daysSince(last.date, today), source: last.source,
      ...(last.time ? { time: last.time, detected_at: last.detected_at } : {}),
      // no breach yet this water year: the season's first breach rule applies
      first_of_season: last.state === "closed" && !events.some((e) => e.state === "open" && e.date >= wyStart(today)),
      recent_events: events.slice(-6).reverse(),
    } : null,
    stage: latest ? {
      latest_reading: latest,
      used: Boolean(stage0),
      today_est_ft: todayRow?.stage_ft ?? null,
      crest_today_ft: todayRow?.crest_ft ?? null,
      breach_level_today_ft: todayRow?.breach_level_ft ?? null,
      crest_floor_ft: crestFloor,
      readings: readings.slice(-16),
      series: stageSeries,
      sensor_daily: sensorDays,
      // whole Pacific days, so the level chart's daily means hand off to it at midnight
      sensor_hourly: hourly.filter((h) => pacificDate(h.t) >= addDays(today, -7)),
      sensor_now: live5.at(-1) || hourly.at(-1) || null,
      export: staff?.export ?? null,
    } : null,
    outlook,
    closure,
    peak,
    peak_heavy: peakHeavy,
    recent: {
      rain: rain.filter((r) => r.date >= addDays(today, -30) && r.date < today),
      last_wet_hour_at: (() => { const t = lastWetHour(today, crn, mrms); return t == null ? null : new Date(t).toISOString(); })(),
      season_rain_in: rain.filter((r) => r.date >= wyStart(today) && r.date < today).reduce((a, r) => a + (r.rain_in || 0), 0),
      season_missing_days: rain.filter((r) => r.date >= wyStart(today) && r.date < today && r.rain_in == null).length,
      season_filled_days: rain.filter((r) => r.date >= wyStart(today) && r.date < today && r.filled_hours).length,
      tides: tide,
      waves: wave,
    },
    model: { exported: params.exported, thresholds: params.thresholds, skill: params.skill, crest: params.best?.crest || params.unified, best: params.best,
      breach_levels: params.breach_levels, closure: params.closure ? { skill: params.closure.skill } : null, levels: params.levels, levels_record: params.levels_record, alert_threshold: params.alert_threshold },
    forecast: gefs ? { source: "NOAA GEFS ensemble mean", run: gefs.run, available_at: gefs.available_at, correction: gefs.correction }
      : { source: "Open-Meteo (backup)" },
    sources: status,
    warnings,
  };
}

const daysSince = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

export default async (req) => {
  if (req.method !== "GET") return new Response("Not found", { status: 404 });
  const body = JSON.stringify(statusToShown(await buildStatus()));
  return new Response(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Netlify-CDN-Cache-Control": "public, s-maxage=300, stale-while-revalidate=900",
    },
  });
};

export const config = { path: "/devereux/api/status" };
