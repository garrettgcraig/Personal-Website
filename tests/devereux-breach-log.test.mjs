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
