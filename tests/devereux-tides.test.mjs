// Tide layer after the static file ends: netlify/lib/devereux-tides.mjs and devereux/tides.js.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recentTides, toHourly } from "../netlify/lib/devereux-tides.mjs";
import { joinTides } from "../devereux/tides.js";

const NOW = Date.parse("2026-12-27T07:37:00Z"), HOUR = 3600000;
const file = JSON.parse(readFileSync(new URL("../devereux/tide-history.json", import.meta.url)));
const stamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const day = (s) => Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}T00:00Z`);

// NOAA stand-in: 6-minute levels up to now, hourly predictions; one request covers at most 31 days
function noaa({ fail = () => false } = {}) {
  const calls = [];
  const fetcher = async (url) => {
    const q = new URL(url).searchParams;
    calls.push(q);
    if (fail(q)) return new Response("", { status: 503 });
    const a = day(q.get("begin_date")), b = day(q.get("end_date")) + 24 * HOUR;
    assert.ok(b - a <= 31 * 24 * HOUR && b > a);
    const rows = [], obs = q.get("product") === "water_level";
    for (let t = a; t < b && !(obs && t > NOW); t += obs ? HOUR / 10 : HOUR) rows.push({ t: stamp(t), v: obs ? "3.210" : "2.500" });
    return Response.json(obs ? { data: rows } : { predictions: rows });
  };
  return { calls, fetcher };
}
function store() {
  const m = new Map();
  return { m, get: async (k) => m.get(k) ?? null, setJSON: async (k, v) => { m.set(k, structuredClone(v)); } };
}

test("no hour is missing between the tide file and the end of the forecast", async () => {
  const t = joinTides(file, await recentTides("2026-11", { now: NOW, ...noaa() }));
  const at = (iso) => (Date.parse(iso) - Date.parse(file.start_utc)) / HOUR;
  for (let i = at("2026-11-01T00:00Z"); i <= at("2026-12-27T07:00Z"); i++) assert.notEqual(t.observed[i], null, `hour ${i}`);
  assert.equal(t.observed[at("2026-12-27T08:00Z")], null);
  for (let i = 0; i < at("2027-01-06T00:00Z"); i++) assert.notEqual(t.predicted[i], null, `hour ${i}`);
  assert.deepEqual(t.observed.slice(0, at("2026-11-01T00:00Z")), file.observed.slice(0, at("2026-11-01T00:00Z")));
});

test("finished months are fetched once, the current month every time", async () => {
  const blobs = store();
  await recentTides("2026-11", { now: NOW, blobs, ...noaa() });
  assert.equal(blobs.m.get("tides/2026-11").final, true);
  assert.equal(blobs.m.get("tides/2026-12").final, false);
  const again = noaa();
  const r = await recentTides("2026-11", { now: NOW, blobs, fetcher: again.fetcher });
  assert.ok(!again.calls.some((q) => q.get("begin_date").startsWith("202611")));
  assert.equal(r.observed[0], 321);
});

test("a NOAA outage keeps the last good copy and is reported as incomplete", async () => {
  const blobs = store();
  await recentTides("2026-12", { now: NOW, blobs, ...noaa() });
  const r = await recentTides("2026-12", { now: NOW, blobs, ...noaa({ fail: () => true }) });
  assert.equal(r.complete, false);
  assert.equal(r.observed[0], 321);
  const half = await recentTides("2026-12", { now: NOW, ...noaa({ fail: (q) => q.get("product") === "water_level" }) });
  assert.equal(half.observed[0], null);
  assert.equal(half.predicted[0], 250); // the chart draws predictions where observations are missing
});

test("blank readings stay missing and bad months are refused", async () => {
  assert.deepEqual(toHourly([{ t: "2026-12-01 00:00", v: "" }, { t: "2026-12-01 01:06", v: "9" }, { t: "2026-12-01 01:00", v: "-0.5" }], Date.parse("2026-12-01T00:00Z"), 3), [null, -50, null]);
  for (const bad of [null, "", "2026-13", "2027-06", "1990-01"]) assert.equal(await recentTides(bad, { now: NOW, ...noaa() }), null);
});
