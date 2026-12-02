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
