// Scheduled every 5 minutes (production deploys only): keep a permanent record of the slough's
// 5-minute water levels, one blob per Pacific day, so a storm can be replayed later exactly as the
// sensor reported it (LI-COR's own archive can be revised or aged out). Each run re-reads the last
// 2 days, so a missed run leaves no gap. Once a day it also copies the radar (MRMS) rain record,
// which the live store keeps only 35 days.
//
//   event-log/level5/<YYYY-MM-DD>   { readings: [[epoch ms, ft], ...], updated_at }
//   event-log/mrms/<YYYY-MM-DD>     the mrms-hourly record as it stood that day
//   event-log/status/<ISO minute>   each hourly status as issued (written by devereux-alert-check.mjs)
//   event-log/breach-check/<YYYY-MM-DD>  { rows: [[run ms, mouth state, newest reading ms, its ft, opening detected ms, rule, sent], ...] }
//                                   every 5-minute breach check (written by devereux-breach-check.mjs), so a late alert can be traced
//   event-log/breach-alert/<ISO minute>  each breach alert as sent: which check sent it, the opening, and the delivery result
//   event-log/breaches              { breaches: [{date, time, kind, p, p_date, p_issued_at, stage, rain, days_closed}, ...] }
//                                   each breach since the event log began, scored as the live page showed it (recordLiveBreach,
//                                   from devereux-alert-check.mjs); the Model tab adds these to its "Each breach" chart and table
import { sensor, localClock } from "./devereux-api.mjs";
import { store } from "../lib/devereux-gefs.mjs";

const pacificDate = (t) => localClock(t).slice(0, 10);

// Add one breach-check run to that day's record. Never throws: logging must not stop an alert.
export async function logBreachCheck(blobs, row, now = Date.now()) {
  if (!blobs) return;
  try {
    const key = `event-log/breach-check/${pacificDate(now)}`;
    const prev = (await blobs.get(key, { type: "json" }).catch(() => null))?.rows || [];
    await blobs.setJSON(key, { rows: [...prev, row] });
  } catch (e) { console.log(`breach-check log: ${e.message}`); }
}

export async function logBreachAlert(blobs, entry, now = Date.now()) {
  if (!blobs) return;
  try { await blobs.setJSON(`event-log/breach-alert/${new Date(now).toISOString().slice(0, 16)}`, entry); } catch (e) { console.log(`breach-alert log: ${e.message}`); }
}

const addDaysIso = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
export const BREACHES_KEY = "event-log/breaches";

/**
 * Once a breach day is over, add the breach to event-log/breaches, scored the way the Model tab
 * scores past breaches but with what the live page actually showed: the highest score it gave the
 * breach day or the day before, in any hourly status issued before the breach (event-log/status/),
 * counting a day's score from before any missed-window rescore (p_before_miss).
 * Nothing after the breach is used for the score. status: the current status as shown (sensor
 * datum); levels are saved on the model's datum (minus showFt), like model-report.json.
 * Returns the new entry, or null when there is nothing to add. Never throws.
 */
export async function recordLiveBreach(blobs, status, showFt) {
  if (!blobs) return null;
  try {
    const m = status?.mouth;
    if (m?.state !== "open" || !m.since || status.today <= m.since) return null;
    const D = m.since;
    const prev = (await blobs.get(BREACHES_KEY, { type: "json" }).catch(() => null))?.breaches || [];
    if (prev.some((b) => Math.abs(daysBetween(b.date, D)) <= 2)) return null;
    const t = m.time ? Date.parse(m.time) : Date.parse(`${D}T00:00:00-08:00`);
    // statuses issued in the days up to the breach (keys are UTC minutes)
    const keys = [];
    for (let k = -3; k <= 1; k++) {
      const { blobs: list } = await blobs.list({ prefix: `event-log/status/${addDaysIso(D, k)}` });
      for (const b of list) if (Date.parse(`${b.key.slice("event-log/status/".length)}:00Z`) < t) keys.push(b.key);
    }
    let best = null, before = null;
    for (const key of keys.sort()) {
      const s = await blobs.get(key, { type: "json" }).catch(() => null);
      if (!s) continue;
      if (s.mouth?.state === "closed") before = s;
      for (const r of s.outlook || []) {
        // a day rescored after its predicted breach hours passed (p_before_miss) still showed its
        // full score earlier that day, so the score before the rescore counts
        const pv = Math.max(r.p ?? -1, r.p_before_miss ?? -1);
        if ((r.date === D || r.date === addDaysIso(D, -1)) && pv >= 0 && (!best || pv > best.p)) best = { p: pv, p_date: r.date, p_issued_at: s.generated_at, ...(r.p_before_miss > (r.p ?? -1) ? { before_miss: true } : {}) };
      }
    }
    if (!best || !before) return null;
    // the slough's peak just before the fall, from the logged 5-minute readings
    const rows = [];
    for (const d of [addDaysIso(D, -1), D, addDaysIso(D, 1)]) rows.push(...((await blobs.get(`event-log/level5/${d}`, { type: "json" }).catch(() => null))?.readings || []));
    const near = rows.filter(([ms]) => ms <= t && ms >= t - 12 * 3600000).map(([, ft]) => ft);
    const hourly = (status.stage?.sensor_hourly || []).filter((h) => h.t <= t + 3600000 && h.t >= t - 12 * 3600000).map((h) => h.ft - showFt);
    const peak = near.length ? Math.max(...near) : hourly.length ? Math.max(...hourly) : null;
    const rain = (status.recent?.rain || []).find((r) => r.date === D)?.rain_in;
    const entry = {
      date: D, time: m.time || null, kind: before.mouth.first_of_season ? "first" : "later",
      p: Math.round(best.p * 10000) / 10000, p_date: best.p_date, p_issued_at: best.p_issued_at, ...(best.before_miss ? { before_miss: true } : {}),
      stage: peak == null ? null : Math.round(peak * 100) / 100, rain: rain == null ? null : Math.round(rain * 100) / 100,
      // counted the way model-report.json counts it: the closure day is day 1
      days_closed: daysBetween(before.mouth.since, D) + 1,
    };
    await blobs.setJSON(BREACHES_KEY, { breaches: [...prev, entry].sort((a, b) => a.date.localeCompare(b.date)), updated_at: new Date().toISOString() });
    return entry;
  } catch (e) { console.log(`breaches log: ${e.message}`); return null; }
}

export async function mergeLevels(blobs, readings, now = Date.now()) {
  const byDay = {};
  for (const r of readings) (byDay[pacificDate(r.t)] ||= []).push([r.t, Math.round(r.ft * 1000) / 1000]);
  const out = {};
  for (const [day, rows] of Object.entries(byDay)) {
    const key = `event-log/level5/${day}`;
    const prev = (await blobs.get(key, { type: "json" }).catch(() => null))?.readings || [];
    const m = new Map(prev);
    for (const [t, ft] of rows) m.set(t, ft);
    if (m.size === prev.length) { out[day] = "unchanged"; continue; }
    await blobs.setJSON(key, { readings: [...m].sort((a, b) => a[0] - b[0]), updated_at: new Date(now).toISOString() });
    out[day] = m.size;
  }
  return out;
}

export default async () => {
  const blobs = store();
  const out = {};
  try { out.level5 = await mergeLevels(blobs, await sensor(2, 5)); } catch (e) { out.level5 = `error: ${e.message}`; }
  const now = new Date();
  if (now.getUTCHours() === 12 && now.getUTCMinutes() < 5) {
    try {
      const rec = await blobs.get("mrms-hourly", { type: "json" });
      if (rec) { await blobs.setJSON(`event-log/mrms/${pacificDate(now.getTime())}`, rec); out.mrms = "saved"; }
    } catch (e) { out.mrms = `error: ${e.message}`; }
  }
  console.log(JSON.stringify(out));
};

export const config = { schedule: "*/5 * * * *" };
