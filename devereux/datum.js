// Slough levels on the page match the UC Davis / State Parks sensor's own chart (ft NAVD88 as the
// sensor reports it). The model and its breach levels were fit on CCBER's staff-gauge datum, which
// reads 0.21 ft lower (model-params.json licor_offset_ft), so the model keeps working on that
// datum and levels are raised by SHOW_FT only where they leave the server or a data file for display.
// Differences (margins, rises, drops) don't change. Tides and waves are NOAA's and are not shifted.
export const SHOW_FT = 0.21;
const up = (v) => (typeof v === "number" ? v + SHOW_FT : v);
const ROW_KEYS = ["stage_ft", "model_stage_ft", "crest_ft", "max_level_ft", "breach_level_ft"];
const shiftRow = (r) => { if (r && typeof r === "object") for (const k of ROW_KEYS) if (k in r) r[k] = up(r[k]); return r; };
const shiftFt = (r) => { if (r && typeof r === "object" && "ft" in r) r.ft = up(r.ft); return r; };

// The status from /devereux/api/status, with every slough level raised to the sensor's datum.
// Works on a copy that shares no objects, so a reading that appears twice is raised once each.
export function statusToShown(status) {
  const s = JSON.parse(JSON.stringify(status));
  const st = s.stage;
  if (st) {
    for (const k of ["today_est_ft", "crest_today_ft", "breach_level_today_ft", "crest_floor_ft"]) if (k in st) st[k] = up(st[k]);
    shiftFt(st.latest_reading); shiftFt(st.sensor_now);
    for (const a of [st.readings, st.sensor_daily, st.sensor_hourly]) for (const r of a || []) shiftFt(r);
    for (const r of st.series || []) { shiftFt(r); r.lo = up(r.lo); r.hi = up(r.hi); r.breach_level_ft = up(r.breach_level_ft); }
  }
  for (const r of s.outlook || []) shiftRow(r);
  shiftRow(s.peak); shiftRow(s.peak_heavy);
  const bl = s.model?.breach_levels;
  if (bl) {
    for (const k of Object.keys(bl)) if (/_ft$/.test(k)) bl[k] = up(bl[k]);
    for (const e of bl.events || []) e.peak_ft = up(e.peak_ft);
  }
  return s;
}

// readings [{t, ft}] (the live API)
export const readingsToShown = (rows) => rows.map((r) => ({ ...r, ft: up(r.ft) }));
// stage-history.json rows [date, mean ft, max ft, src]
export const stageRowsToShown = (rows) => rows.map(([d, ft, mx, ...rest]) => [d, up(ft), up(mx), ...rest]);
// events.json: event peak levels and example hourly rows [time, slough ft, tide obs, tide pred]
export function eventsToShown(j) {
  if (!j) return j;
  for (const e of j.events || []) if ("peak_level_ft" in e) e.peak_level_ft = up(e.peak_level_ft);
  for (const x of j.examples || []) if (x.hourly) x.hourly = x.hourly.map(([t, lv, ...rest]) => [t, up(lv), ...rest]);
  return j;
}
