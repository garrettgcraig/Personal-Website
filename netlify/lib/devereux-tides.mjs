// Hourly NOAA tides at Santa Barbara (station 9411340), ft NAVD88 in hundredths, from any month up to
// the end of the forecast. Fills the level chart's tide layer after devereux/tide-history.json ends.
// Fetched a calendar month (UTC) at a time, the most NOAA serves of 6-minute levels in one request.
// A month's last good copy is kept in Netlify Blobs; once the month is well past and complete it is
// not fetched again.
const HOUR = 3600000, DAY = 24 * HOUR;
const URL_BASE = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?station=9411340&datum=NAVD&units=english"
  + "&time_zone=gmt&format=json&application=garrettgcraig_devereux";
const AHEAD_DAYS = 11; // predictions run past the 10-day forecast
const SETTLED_DAYS = 7; // days after a month ends before its copy can be final
const MAX_MONTHS = 60;

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll("-", "");

// NOAA rows ({t: "YYYY-MM-DD HH:MM" in UTC, v}) onto the hourly grid; off-hour and blank readings are skipped.
export function toHourly(rows, start, n) {
  const out = new Array(n).fill(null);
  for (const r of rows || []) {
    const i = (Date.parse(r.t.replace(" ", "T") + "Z") - start) / HOUR;
    if (!Number.isInteger(i) || i < 0 || i >= n || r.v === "" || r.v == null || !Number.isFinite(Number(r.v))) continue;
    out[i] = Math.round(Number(r.v) * 100);
  }
  return out;
}

async function noaa(query, fetcher) {
  const r = await fetcher(`${URL_BASE}&${query}`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`NOAA tides ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(`NOAA tides: ${j.error.message}`);
  return j.data || j.predictions || [];
}

async function month(start, end, now, blobs, fetcher) {
  const key = `tides/${new Date(start).toISOString().slice(0, 7)}`;
  const saved = blobs ? await blobs.get(key, { type: "json" }).catch(() => null) : null;
  if (saved?.final) return { ...saved, ok: true };
  const n = (end - start) / HOUR;
  const last = end - DAY;
  const [obs, pred] = await Promise.allSettled([
    start > now ? [] : noaa(`product=water_level&begin_date=${ymd(start)}&end_date=${ymd(Math.min(last, now))}`, fetcher),
    noaa(`product=predictions&interval=h&begin_date=${ymd(start)}&end_date=${ymd(last)}`, fetcher),
  ]);
  const blank = new Array(n).fill(null);
  const ok = obs.status === "fulfilled" && pred.status === "fulfilled";
  const m = {
    observed: obs.status === "fulfilled" ? toHourly(obs.value, start, n) : saved?.observed || blank,
    predicted: pred.status === "fulfilled" ? toHourly(pred.value, start, n) : saved?.predicted || blank,
  };
  m.final = ok && now > end + SETTLED_DAYS * DAY && m.observed.some((v) => v != null) && m.predicted.every((v) => v != null);
  if (blobs && (obs.status === "fulfilled" || pred.status === "fulfilled")) await blobs.setJSON(key, m).catch(() => {});
  return { ...m, ok };
}

// `from`: "YYYY-MM". Returns the tide-history.json layout, or null when `from` is not usable.
export async function recentTides(from, { now = Date.now(), blobs = null, fetcher = fetch } = {}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(from || "")) return null;
  const [y, mo] = from.split("-").map(Number);
  const start = Date.UTC(y, mo - 1, 1), stop = now + AHEAD_DAYS * DAY;
  const starts = [];
  for (let i = 0, t = start; t <= stop; t = Date.UTC(y, mo - 1 + ++i, 1)) starts.push([t, Date.UTC(y, mo + i, 1)]);
  if (start > now || starts.length > MAX_MONTHS) return null;
  const months = await Promise.all(starts.map(([a, b]) => month(a, b, now, blobs, fetcher)));
  const n = Math.floor((stop - start) / HOUR);
  return {
    start_utc: new Date(start).toISOString(), step_h: 1, complete: months.every((m) => m.ok),
    observed: months.flatMap((m) => m.observed).slice(0, n),
    predicted: months.flatMap((m) => m.predicted).slice(0, n),
  };
}
