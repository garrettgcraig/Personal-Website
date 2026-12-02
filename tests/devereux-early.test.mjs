// Early breach notices (devereux/alerts.js decideEarly), replayed on the Dec 1, 2026 breach.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decideEarly, earlyGateOpen, fallingRun } from "../devereux/alerts.js";

// 5-minute levels from the event log, model datum: [seconds - 1796000000, ft * 1000]
const dec1 = JSON.parse(readFileSync(new URL("./fixtures/devereux-dec1-level5.json", import.meta.url)))
  .map(([s, m]) => ({ t: (s + 1796000000) * 1000, ft: m / 1000 }));
const T = (ms) => new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
const gate = { p_today: 0.9, p_yesterday: 0.3, last_wet_ms: Date.parse("2026-12-01T20:00:00Z"), breach_level_ft: 9.8 };
const found = Date.parse("2026-12-02T03:35:00Z"); // the breach rule fired on the 7:35 PM reading

function replay(rows, g, stopAt = Infinity) {
  let st = {}; const sent = [];
  for (let i = 1; i <= rows.length; i++) {
    const now = rows[i - 1].t + 10 * 60000; // readings arrive about 10 minutes late
    if (rows[i - 1].t >= stopAt) break;
    const e = decideEarly(st, rows.slice(0, i), g, now, 0.21);
    if (e.send) sent.push([T(rows[i - 1].t), e.state.stage === "ended" ? e.state.ended : e.state.stage, e.alert.title]);
    st = e.state;
  }
  return sent;
}

test("Dec 1: may be breaching on the 6:55 PM reading, still breaching once 0.1 ft down", () => {
  const sent = replay(dec1, gate, found);
  assert.deepEqual(sent.map((s) => s.slice(0, 2)), [["6:55 PM", "may"], ["7:20 PM", "still"]]);
  assert.match(sent[0][2], /may be breaching/);
});

test("Dec 1: no notice all day before the peak", () => {
  const before = dec1.filter((r) => r.t <= Date.parse("2026-12-02T02:40:00Z"));
  assert.deepEqual(replay(before, gate), []);
});

test("gate: needs a forecast breach chance and rain or the breach level", () => {
  const now = Date.parse("2026-12-02T03:00:00Z");
  assert.equal(earlyGateOpen(gate, 9.0, now), true); // rain 7 h ago
  assert.equal(earlyGateOpen({ ...gate, p_today: 0.05, p_yesterday: 0.1 }, 9.0, now), false);
  assert.equal(earlyGateOpen({ ...gate, last_wet_ms: now - 13 * 3600000 }, 9.0, now), false);
  assert.equal(earlyGateOpen({ ...gate, last_wet_ms: null }, 9.9, now), true); // at the breach level
});

test("false alarm when the level climbs back to its peak, then a 2-hour pause", () => {
  const t0 = Date.parse("2026-12-02T00:00:00Z"), M = 300000;
  const lv = [9.70, 9.69, 9.68, 9.67, 9.68, 9.70, 9.69, 9.68, 9.67];
  const rows = lv.map((ft, i) => ({ t: t0 + i * M, ft }));
  const sent = replay(rows, { ...gate, last_wet_ms: t0 });
  assert.deepEqual(sent.map((s) => s[1]), ["may", "false alarm"]);
  assert.equal(fallingRun(rows.slice(0, 4)).peak_ft, 9.70);
});

test("last wet hour: newest hour with 0.01 in or more, gauge first, radar for its gaps", async () => {
  const { lastWetHour } = await import("../netlify/functions/devereux-api.mjs");
  const crn = { hourly: { "2026-12-01T14:00": 0.2, "2026-12-01T15:00": 0.0 } };
  const mrms = { hourly: { "2026-12-01T16:00": 0.05, "2026-12-01T15:00": 0.3 } };
  assert.equal(lastWetHour("2026-12-01", crn, mrms), Date.parse("2026-12-02T00:00:00Z")); // 4 PM PST hour end
  assert.equal(lastWetHour("2026-12-01", {}, {}), null);
});
