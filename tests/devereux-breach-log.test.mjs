import { test } from "node:test";
import assert from "node:assert/strict";
import { logBreachCheck, logBreachAlert } from "../netlify/functions/devereux-event-log.mjs";

const fakeStore = () => {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? structuredClone(m.get(k)) : null; }, async setJSON(k, v) { m.set(k, structuredClone(v)); } };
};

test("breach-check runs append to the Pacific day's record", async () => {
  const s = fakeStore();
  const t = Date.parse("2026-12-02T03:40:00Z"); // 7:40 PM Dec 1 Pacific
  await logBreachCheck(s, [t, "closed", t - 600000, 9.5, null, null, false], t);
  await logBreachCheck(s, [t + 300000, "closed", t - 300000, 9.4, t - 300000, "first of season", true], t + 300000);
  assert.equal(s.m.get("event-log/breach-check/2026-12-01").rows.length, 2);
});

test("logging never throws and skips a missing store", async () => {
  await logBreachCheck(null, [1], 0);
  const bad = { async get() { throw new Error("down"); }, async setJSON() { throw new Error("down"); } };
  await logBreachCheck(bad, [1], 0);
  await logBreachAlert(bad, { via: "x" }, 0);
});

test("a breach is scored from statuses issued before it, once the breach day is over", async () => {
  const { recordLiveBreach } = await import("../netlify/functions/devereux-event-log.mjs");
  const s = fakeStore();
  s.list = async ({ prefix }) => ({ blobs: [...s.m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) });
  const closed = (gen, rows) => ({ generated_at: gen, mouth: { state: "closed", since: "2026-03-07", first_of_season: true }, outlook: rows });
  s.m.set("event-log/status/2026-12-01T18:05", closed("2026-12-01T18:05:00Z", [{ date: "2026-12-01", p: 0.015, p_before_miss: 0.9 }, { date: "2026-12-02", p: 0.2 }]));
  s.m.set("event-log/status/2026-12-02T01:05", closed("2026-12-02T01:05:00Z", [{ date: "2026-11-29", p: 0.99 }, { date: "2026-12-01", p: 0.85 }]));
  // issued after the breach (6:40 PM Pacific = 02:40 UTC): must not count
  s.m.set("event-log/status/2026-12-02T03:05", closed("2026-12-02T03:05:00Z", [{ date: "2026-12-01", p: 0.999 }]));
  s.m.set("event-log/level5/2026-12-01", { readings: [[Date.parse("2026-12-02T02:40:00Z"), 9.681], [Date.parse("2026-12-02T03:30:00Z"), 8.1]] });
  const open = (today) => ({ today, mouth: { state: "open", since: "2026-12-01", time: "2026-12-02T02:40:00.000Z" }, recent: { rain: [{ date: "2026-12-01", rain_in: 1.28 }] }, stage: {} });
  assert.equal(await recordLiveBreach(s, open("2026-12-01"), 0.21), null, "waits until the breach day is over");
  const e = await recordLiveBreach(s, open("2026-12-02"), 0.21);
  assert.deepEqual({ p: e.p, p_date: e.p_date, kind: e.kind, stage: e.stage, rain: e.rain, days_closed: e.days_closed }, { p: 0.9, p_date: "2026-12-01", kind: "first", stage: 9.68, rain: 1.28, days_closed: 270 });
  assert.equal(await recordLiveBreach(s, open("2026-12-03"), 0.21), null, "recorded once");
  assert.equal(s.m.get("event-log/breaches").breaches.length, 1);
});
