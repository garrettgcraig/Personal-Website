// Devereux Slough breach model, ported from the Python project (devereux-breach).
// Pure functions only: no network. netlify/functions/devereux-api.mjs fetches the
// data and calls forecast(). Parameters come from model-params.json, exported by
// devereux-breach/src/export_web.py.

const DAY = 86400000;

export const iso = (d) => new Date(d).toISOString().slice(0, 10);
export const addDays = (isoDate, n) => iso(Date.parse(isoDate) + n * DAY);
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

export function dateRange(start, end) {
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

// Water year starts Oct 1: WY2027 = 2026-10-01 .. 2027-09-30.
export const waterYear = (d) => Number(d.slice(0, 4)) + (Number(d.slice(5, 7)) >= 10 ? 1 : 0);
export const wyStart = (d) => `${waterYear(d) - 1}-10-01`;
const dayOfYear = (d) => daysBetween(`${d.slice(0, 4)}-01-01`, d) + 1;
const sigmoid = (z) => 1 / (1 + Math.exp(-z));

export const crestFt = (dc, c) => c.c_inf - (c.c_inf - c.c0) * Math.exp(-dc / c.tau);

// Water balance: roll stage forward from a reading through daily rain P (inches).
// rest (optional): the starting reading is from partway through day i0. {rain_in: forecast
// rain still to fall that day, frac: fraction of the day left}. Day i0 then ends at the
// reading plus the inflow still to come: that share of the day's rain response, and the
// lagged runoff from the two days before for the rest of the day, less the day's losses.
function simulateStage(P, dates, i0, ft0, closedSince, wb, rest = null) {
  const out = new Array(dates.length).fill(null);
  let s = ft0;
  // wb.carry: the slough answers rain within hours (rise starts 3-4 h after rain begins, and
  // after the rain stops it gains only about a fifth more, within 6-8 h; devereux-breach
  // results/storm_response.csv, 49 storms). So the day's total response (a0 + a1 + a2) lands on
  // the rain day, with only wb.carry of it on the next day. The fitted lags describe daily
  // means, which trail the level itself. Without wb.carry the fitted daily-mean form is used.
  const sameDay = wb.carry != null, c = wb.carry ?? 0, A = wb.a0 + wb.a1 + wb.a2;
  if (rest) {
    const n = i0, dc = daysBetween(closedSince, dates[n]) + 1;
    const share = P[n] > 0 ? Math.min(1, rest.rain_in / P[n]) : 0;
    const inflow = sameDay
      ? ((1 - c) * A * P[n] + wb.b * Math.max(P[n] - wb.ia, 0)) * share + c * A * (P[n - 1] || 0) * rest.frac
      : (wb.a0 * P[n] + wb.b * Math.max(P[n] - wb.ia, 0)) * share
        + (wb.a1 * (P[n - 1] || 0) + wb.a2 * (P[n - 2] || 0)) * rest.frac;
    const loss = wb.e0 + wb.e1 * Math.cos((2 * Math.PI * (dayOfYear(dates[n]) - 200)) / 365.25) + wb.q * Math.exp(-dc / 7);
    s = s + Math.exp(-wb.beta * (s - 6)) * inflow - loss * rest.frac;
  }
  out[i0] = s;
  for (let n = i0 + 1; n < dates.length; n++) {
    const dc = daysBetween(closedSince, dates[n]) + 1;
    const inflow = sameDay
      ? (1 - c) * A * P[n] + c * A * (P[n - 1] || 0) + wb.b * Math.max(P[n] - wb.ia, 0)
      : wb.a0 * P[n] + wb.a1 * (P[n - 1] || 0) + wb.a2 * (P[n - 2] || 0) + wb.b * Math.max(P[n] - wb.ia, 0);
    const loss = wb.e0 + wb.e1 * Math.cos((2 * Math.PI * (dayOfYear(dates[n]) - 200)) / 365.25) + wb.q * Math.exp(-dc / 7);
    s = s + Math.exp(-wb.beta * (s - 6)) * inflow - loss;
    out[n] = s;
  }
  return out;
}

/**
 * Slough level from the latest reading through the forecast horizon, with a range.
 * The middle line uses observed rain before `today` and forecast rain after. The range
 * reruns the forecast days with params.rain_scenarios (e.g. half and 1.5x the forecast
 * rain), then widens each edge by the 80th-percentile model error, which grows with
 * days since the reading and rain since the reading (params.stage_error_80).
 * Returns [{date, ft, lo, hi, phase: "reading" | "estimated" | "forecast", rain_in}].
 */
export function stageOutlook({ rain, today, closedSince, stage0, params }) {
  const dates = rain.map((r) => r.date);
  const i0 = dates.indexOf(stage0.date);
  if (i0 < 0) return [];
  const P = rain.map((r) => r.rain_in ?? 0);
  const scaled = (k) => P.map((p, n) => (dates[n] >= today ? p * k : p));
  const [kLo, kHi] = params.rain_scenarios;
  const wb = params.water_balance;
  const PLo = scaled(kLo), PHi = scaled(kHi);
  const R = stage0.rest || null;
  const restK = (k) => (R ? { ...R, rain_in: R.rain_in * k } : null);
  const mid = simulateStage(P, dates, i0, stage0.ft, closedSince, wb, R);
  const lo = simulateStage(PLo, dates, i0, stage0.ft, closedSince, wb, restK(kLo));
  const hi = simulateStage(PHi, dates, i0, stage0.ft, closedSince, wb, restK(kHi));
  const e = params.stage_error_80;
  const out = [];
  let cumLo = 0, cumHi = 0;
  for (let n = i0; n < dates.length; n++) {
    if (n > i0) { cumLo += PLo[n]; cumHi += PHi[n]; }
    const days = n - i0 + (R ? R.frac : 0);
    const err = (cum) => (days ? e.a + e.per_day * days + e.per_in * (cum + (R ? R.rain_in : 0)) : 0);
    out.push({
      date: dates[n],
      ft: mid[n],
      lo: lo[n] - err(cumLo),
      hi: hi[n] + err(cumHi),
      // a mid-day live reading rolls on to the end of that day, so day i0 is a forecast too
      phase: n === i0 && !R ? "reading" : dates[n] < today ? "estimated" : "forecast",
      rain_in: rain[n].rain_in,
    });
  }
  return out;
}

/** The Breach Watch level for a daily model score: the highest level whose lower bound it meets. */
export const levelOf = (p, levels) => (p == null ? null : [...levels].reverse().find((l) => p >= l.min) ?? levels[0]);

/**
 * Run the forecast.
 *  rain: [{date, rain_in, src}] covering at least (today - 120 d) .. (today + horizon - 1),
 *        observed before today, forecast from today on.
 *  closedSince: ISO date the mouth last closed.
 *  stage0: {date, ft, rest?} latest stage reading (ft NAVD88) on or before today, or null.
 *          rest {rain_in, frac}: for a reading from partway through today, the forecast rain
 *          still to fall today and the fraction of the day left (see simulateStage).
 *  crestFloor: highest level (ft) in the first 3 days after the mouth closed, or null.
 * The daily breach score is the crest-curve hazard (devereux-breach/src/unified.py): how far
 * the slough sits below a berm crest that rebuilds after each closure, plus rain. It ranks
 * risk well but isn't a calibrated probability, so the page reports levels (params.levels).
 * With no level estimate it falls back to the rain-only logistic model.
 */
/** The site's breach score (devereux-breach models/best_daily.json): a logistic model,
 *  logit p = intercept + sum(coef[k] * x[k]). best_daily uses rain_in (that day), rain_wy (rain
 *  since Oct 1 through the day), log_dc (ln of berm age, days) and maxlvl (highest measured daily
 *  mean since the closure, through the day before). Older exports used rain_prev, margin and
 *  margin_max; any input named in coef is read from x. */
export function bestScore(x, B) {
  let z = B.intercept;
  for (const [k, c] of Object.entries(B.coef)) z += c * (x[k] ?? 0);
  return sigmoid(z);
}

export function forecast({ rain, today, closedSince, stage0, params, showFrom, crestFloor = null, levelHistory = [], scoreRain = {} }) {
  const P = rain.map((r) => r.rain_in ?? 0);
  const dates = rain.map((r) => r.date);
  const decay = params.api_decay;
  // rolling features
  const api = [];
  const rain3 = [];
  const rainWy = [];
  P.forEach((p, n) => {
    api.push((n ? api[n - 1] * decay : 0) + p);
    rain3.push(p + (P[n - 1] || 0) + (P[n - 2] || 0));
    const sameWy = n && waterYear(dates[n]) === waterYear(dates[n - 1]);
    rainWy.push((sameWy ? rainWy[n - 1] : 0) + p);
  });

  // water balance from the latest stage reading (none -> rain model only)
  const iStage = stage0 ? dates.indexOf(stage0.date) : -1;
  const stage = iStage >= 0 ? simulateStage(P, dates, iStage, stage0.ft, closedSince, params.water_balance, stage0.rest || null)
    : new Array(dates.length).fill(null);
  // The score's level inputs use the daily-mean form the model was fit on (stage = yesterday's
  // mean rolled forward); the shown level uses the same-day response (wb.carry).
  const wbFit = { ...params.water_balance, carry: undefined };
  const sStage = params.water_balance.carry == null || iStage < 0 ? stage
    : simulateStage(P, dates, iStage, stage0.ft, closedSince, wbFit, stage0.rest || null);

  const L = params.rain_logit;
  const B = params.best;
  // highest level since the closure through each day before: measured daily means, then the
  // simulated level for days past the latest reading
  const measured = new Map(levelHistory.filter((r) => r.date >= closedSince && r.ft != null).map((r) => [r.date, r.ft]));
  const maxBefore = [];
  let run = -Infinity;
  dates.forEach((d, n) => {
    maxBefore.push(run);
    if (d < closedSince) return;
    const v = measured.has(d) ? measured.get(d) : (iStage >= 0 && n >= iStage ? sStage[n] : null);
    if (v != null) run = Math.max(run, v);
  });
  const out = [];
  dates.forEach((d, n) => {
    if (d < (showFrom || today)) return;
    const dc = daysBetween(closedSince, d) + 1; // berm age at start of day, as in training
    // scoreRain[d]: the day's rain still able to push, after a storm's breach window closed
    // without a breach (breachHoursNow); the level and later days keep the full rain
    const rIn = scoreRain[d] ?? P[n];
    const x = { rain_in: rIn, rain_3d: rain3[n], api: api[n], log_dc: Math.log(Math.max(dc, 1)), rain_wy: rainWy[n] };
    const z = L.intercept + L.features.reduce((a, f, k) => a + (L.coef[k] * (x[f] - L.mean[k])) / L.scale[k], 0);
    const pRain = sigmoid(z);
    // One hazard: how far the slough sits below the berm crest, plus the day's rain.
    const U = B?.crest || params.unified;
    // a just-closed berm is at least as high as the water it held back when it closed
    const crest = Math.max(crestFt(dc, U), crestFloor ?? -Infinity);
    const margin = sStage[n] == null ? null : sStage[n] - crest;
    // Displayed breach level: the young-berm rebuilding curve, capped at the median peak
    // of past mature-berm breaches (9.3-10.4 ft observed). The model's crest parameter
    // levels off near the top of that range and is not itself the level breaches happen at.
    const BL = params.breach_levels;
    const breachLevel = BL ? Math.min(crest, BL.mature_median_ft) : crest;
    // first closed day (or no earlier level): the max is the day's own level
    const maxlvl = margin == null ? null : Number.isFinite(maxBefore[n]) ? maxBefore[n] : sStage[n];
    const marginMax = margin == null ? null : sStage[n] - maxlvl;
    const p = margin == null ? pRain
      : B ? bestScore({ rain_in: rIn, rain_prev: P[n - 1] || 0, rain_wy: rainWy[n], log_dc: Math.log(Math.max(dc, 1)), maxlvl, margin, margin_max: marginMax }, B)
      : sigmoid(U.b0 + U.b_margin * margin + U.b_rain * rIn + U.b_rain3 * rain3[n] + U.b_api * api[n]);
    const level = levelOf(p, params.levels);
    out.push({
      date: d,
      observed: d < today,
      rain_in: rain[n].rain_in,
      rain_src: rain[n].src,
      api: api[n],
      days_closed: dc,
      stage_ft: stage[n],
      model_stage_ft: sStage[n],
      crest_ft: crest,
      margin_ft: margin,
      max_level_ft: margin == null ? null : maxlvl,
      margin_max_ft: margin == null ? null : marginMax,
      breach_level_ft: breachLevel,
      below_breach_ft: stage[n] == null ? null : breachLevel - stage[n],
      p_rain: pRain,
      model: margin == null ? "rain only" : "level + rain",
      p,
      level: level.key,
      alert: level.key,
    });
  });
  return out;
}

/** Chance of at least one breach over the given days' independent daily chances. */
export const chanceWithin = (ps) => 1 - ps.reduce((q, p) => q * (1 - (p ?? 0)), 1);

/**
 * When would the slough reach the levels where breaches happen, at its current rate of rise?
 * hourly: [{t: epoch ms, ft}] (live sensor), lo/hi: breach-level range (ft), nowMs.
 * Uses a least-squares slope over the last `fitHours`. Returns
 *   {cur, slope (ft/h), state: "within" | "rising" | "beyond" | "steady", start, end} with
 *   start/end in epoch ms (only for "within" and "rising"). Extrapolation only: more rain
 *   speeds the rise, and the rise slows as storm runoff tapers.
 */
export function breachWindow({ hourly, lo, hi, nowMs, horizonH = 48, fitHours = 6 }) {
  const H = 3600000;
  const last = hourly.at(-1);
  if (!last) return null;
  const pts = hourly.filter((h) => h.t >= last.t - fitHours * H);
  if (pts.length < 3) return null;
  const mt = pts.reduce((a, h) => a + h.t, 0) / pts.length, mf = pts.reduce((a, h) => a + h.ft, 0) / pts.length;
  const slope = (pts.reduce((a, h) => a + (h.t - mt) * (h.ft - mf), 0) / pts.reduce((a, h) => a + (h.t - mt) ** 2, 0)) * H;
  const cur = last.ft, t0 = Math.max(nowMs, last.t);
  if (cur >= lo) return { cur, slope, state: "within", start: t0, end: slope > 0.005 && cur < hi ? Math.min(t0 + ((hi - cur) / slope) * H, t0 + horizonH * H) : t0 + horizonH * H };
  if (!(slope > 0.01)) return { cur, slope, state: "steady" };
  const start = last.t + ((lo - cur) / slope) * H, end = last.t + ((hi - cur) / slope) * H;
  if (start > t0 + horizonH * H) return { cur, slope, state: "beyond" };
  return { cur, slope, state: "rising", start: Math.max(start, t0), end: Math.min(end, t0 + horizonH * H) };
}

/**
 * Most likely breach hours for a storm (devereux-breach analysis/berm/breach_hour.py, rule
 * "peak1"): a storm is a run of wet hours (>= 0.01 in) from its onset, with dry gaps of up to
 * 6 h, lasting at most 72 h; a burst more than 6 h after the last wet hour starts a new storm.
 * The breach comes about 3 h after the start of the storm's single wettest hour (the first if
 * tied), measured on Coal Oil Point hourly rain in PST. The window runs from 2 h before to 3 h
 * after. Checked with each season held out on the 17 breaches: 13 fell inside the window,
 * 14 within 3 h, median error 2 h.
 *  hourly: [[key "YYYY-MM-DDTHH:00" local, rain in the hour ending then], ...] sorted.
 * Returns [{onset, end, total_in, peak, peak_in, predicted, start, finish}] with local keys;
 * peak is the hour-ending key of the wettest hour.
 */
export const BREACH_HOUR = { lag_h: 3, before_h: 2, after_h: 3, wet_in: 0.01, gap_h: 6, max_h: 72 };
export function breachHours(hourly, R = BREACH_HOUR) {
  const H = 3600000;
  const ms = (k) => Date.parse(`${k}:00Z`);
  const key = (t) => new Date(Math.round(t / H) * H).toISOString().slice(0, 13) + ":00";
  const wet = hourly.filter(([, v]) => v >= R.wet_in).map(([k, v]) => [ms(k), v]);
  const storms = [];
  for (const [t, v] of wet) {
    const cur = storms.at(-1);
    if (cur && t - cur.end <= (R.gap_h + 1) * H && t - cur.onset < R.max_h * H) {
      cur.end = t; cur.total += v;
      if (v > cur.peak_in) { cur.peak = t; cur.peak_in = v; }
    } else storms.push({ onset: t, end: t, total: v, peak: t, peak_in: v });
  }
  return storms.map((st) => {
    // keys mark the hour's end, so the wettest hour starts 1 h before its key
    const pred = st.peak - H + R.lag_h * H;
    return { onset: key(st.onset), end: key(st.end), total_in: Math.round(st.total * 100) / 100,
      peak: key(st.peak), peak_in: Math.round(st.peak_in * 100) / 100,
      predicted: key(pred), start: key(pred - R.before_h * H), finish: key(pred + R.after_h * H) };
  });
}

/**
 * Breach hours as of now. A storm whose window has closed with the mouth still shut is a miss:
 * the storm's push came and went without opening the berm. Its window is dropped and timing
 * is rerun on the rain that falls after it (the rest of that storm, then any later storms),
 * repeating until every window shown ends after now. Rain before a missed window has already
 * reached the slough, so `rainAfter(date)` gives the rain that can still push on a day: rain in
 * the hours after the day's last missed window (all of the day's rain if none was missed).
 *  hourly: as breachHours; nowKey: local "YYYY-MM-DDTHH:MM" clock time now.
 * Returns {storms, missed, rainAfter}.
 */
export function breachHoursNow(hourly, nowKey, R = BREACH_HOUR) {
  const missed = [];
  let hrs = hourly, storms = breachHours(hrs, R);
  for (let k = 0; k < 50; k++) {
    const miss = storms.filter((st) => st.finish <= nowKey).at(-1);
    if (!miss) break;
    missed.push(...storms.filter((st) => st.finish <= miss.finish));
    hrs = hrs.filter(([key]) => key > miss.finish);
    storms = breachHours(hrs, R);
  }
  const rainAfter = (date) => {
    const cut = missed.filter((st) => st.finish.slice(0, 10) === date).at(-1)?.finish;
    // hour-ending keys: date's hours run T01:00 .. next day's T00:00
    const next = addDays(date, 1);
    return hourly.filter(([key]) => key > `${date}T00:00` && key <= `${next}T00:00` && (!cut || key > cut))
      .reduce((a, [, v]) => a + (v || 0), 0);
  };
  return { storms, missed, rainAfter };
}

const pacificDay = (ms) =>new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date(ms));

/**
 * Breach rule for a storm (tested on the 17 breaches in the hourly level record, 2018-2026):
 * while the mouth is closed and at least rain_in of rain has fallen at Coal Oil Point over
 * the day and the 2 days before, an hour's average level stands drop_ft or more below the
 * highest hourly average of the past window_h hours (`hours` readings in a row). A closed
 * slough barely drains (a few hundredths of a foot a day), so a fall like that only comes
 * from water leaving through the mouth. It caught all 17 breaches, a median of 1 hour after
 * the peak hour (at most 7), with one extra trigger (Mar 22, 2023, when the mouth was tidal).
 */
export const BREACH_RULE = { drop_ft: 0.5, window_h: 6, hours: 1, rain_in: 0.5, rain_days: 3 };

/**
 * Quick breach rule, for the sensor's 5-minute readings: during a storm (the same rain test
 * as BREACH_RULE), the 15-minute average level stands drop_ft or more below its highest
 * 15-minute average of the past window_h hours. Tested on the loggers' 15-minute readings of
 * the 15 breaches they recorded (2018-2025): a median of 45 minutes after the peak, half an
 * hour for the fastest. Slow breaches still come from BREACH_RULE, which looks further back.
 * Together they caught all 17 breaches in the record with one extra trigger (Mar 22, 2023,
 * when the mouth was tidal).
 * readings: [{t, ft}] sorted by time; rainByDate: {"YYYY-MM-DD": inches}; afterMs: ignore
 * peaks at or before this time. Returns the first {t, detected, peak_ft, now_ft} or null.
 */
export const QUICK_RULE = { drop_ft: 0.4, window_h: 3, avg_min: 15, rain_in: 0.5, rain_days: 3, rule: "quick" };
/**
 * When a breach happened: the time of the slough's highest 5-minute reading in the lookbackH
 * hours before it was detected (the last one, if the peak level repeats), which is the top of
 * the level just before the fall. readings: [{t, ft}]. Returns epoch ms, or null.
 */
export function breachPeakTime(readings, detectedMs, lookbackH = 12) {
  let best = null;
  for (const r of readings) if (r.t <= detectedMs && r.t >= detectedMs - lookbackH * 3600000 && (!best || r.ft >= best.ft)) best = r;
  return best?.t ?? null;
}
/**
 * The season's first breach comes off a berm that has built all summer, with the slough high
 * (8.9 to 10.4 ft at the peak in the record) and the fall fast. So before the season's first
 * breach, a smaller fall counts once the slough has stood at level_ft or higher in the past
 * window_h hours. On the 7 first-of-season breaches with 15-minute records it fired a median
 * of 30 minutes after the peak, with no false triggers in any closed stretch before a season's
 * first breach (2018-2025); without the level test, storms at lower levels set it off.
 */
export const FIRST_RULE = { drop_ft: 0.2, window_h: 2, avg_min: 15, rain_in: 0.5, rain_days: 3, level_ft: 8.5, rule: "first of season" };
export function quickBreach(readings, rainByDate, afterMs = -Infinity, R = QUICK_RULE) {
  const M = 60000, H = 3600000;
  let rainOk = null, rainDay = null;
  const avg = [];
  let lo = 0, sum = 0;
  for (let i = 0; i < readings.length; i++) {
    const { t, ft } = readings[i];
    sum += ft;
    while (readings[lo].t <= t - R.avg_min * M) sum -= readings[lo++].ft;
    avg.push({ t, ft: sum / (i - lo + 1) });
    // the high of the past window_h hours, and when it was (the last high point)
    let peak = null;
    for (let j = avg.length - 1; j >= 0 && t - avg[j].t <= R.window_h * H; j--) if (!peak || avg[j].ft > peak.ft) peak = avg[j];
    if (peak.t <= afterMs || peak.ft - avg.at(-1).ft < R.drop_ft || (R.level_ft != null && peak.ft < R.level_ft)) continue;
    const day = pacificDay(t);
    if (day !== rainDay) {
      rainDay = day; rainOk = 0;
      for (let k = 0; k < R.rain_days; k++) rainOk += rainByDate?.[pacificDay(t - k * 86400000)] ?? 0;
    }
    if (rainOk >= R.rain_in) return { t: peak.t, detected: t, peak_ft: peak.ft, now_ft: avg.at(-1).ft, rule: R.rule ?? "quick" };
  }
  return null;
}

/**
 * Hour-long averages of the sensor's 5-minute readings, one every stepMin minutes, so the
 * breach rule sees a fresh hourly average every few minutes instead of once an hour. Each
 * point is stamped with its window's start, like the sensor's own hourly averages.
 * readings: [{t, ft}] sorted by time. Windows with fewer than minN readings are skipped.
 */
export function rollingHourly(readings, stepMin = 10, minN = 6) {
  const H = 3600000, step = stepMin * 60000, out = [];
  if (!readings.length) return out;
  let lo = 0;
  for (let end = Math.ceil((readings[0].t + H) / step) * step; end <= readings.at(-1).t + 1; end += step) {
    while (lo < readings.length && readings[lo].t <= end - H) lo++;
    let sum = 0, n = 0;
    for (let j = lo; j < readings.length && readings[j].t <= end; j++) { sum += readings[j].ft; n++; }
    if (n >= minN) out.push({ t: end - H, ft: sum / n });
  }
  return out;
}

/**
 * Detect mouth openings and closings from the live water-level sensor (hourly, ft).
 *  - breach, storm rule (needs rain): see BREACH_RULE.
 *  - breach, any time: while closed, the level falls more than 1.5 ft within 6 hours.
 *  - closure: while open (and at least 2 days after opening), the level's range has
 *    stayed under 0.35 ft for 48 hours (no tide gets in). Closed-mouth daily range is
 *    normally about 0.02 ft.
 * The breach is dated to when the fall began (the last high point).
 * hourly: [{t: epoch ms, ft}] sorted by time. rainByDate (optional): {"YYYY-MM-DD": inches},
 * Pacific dates. Returns [{t, state}].
 */
export function detectMouthEvents(hourly, startState, rainByDate = null, R = BREACH_RULE) {
  const H = 3600000;
  const events = [];
  let state = startState;
  let openedAt = null;
  let run = 0; // hourly readings in a row meeting the storm rule's drop
  const rainNear = (t) => {
    if (!rainByDate) return 0;
    let sum = 0;
    for (let k = 0; k < R.rain_days; k++) sum += rainByDate[pacificDay(t - k * 86400000)] ?? 0;
    return sum;
  };
  for (let i = 0; i < hourly.length; i++) {
    const { t, ft } = hourly[i];
    if (state === "closed") {
      let maxPrev = -Infinity, maxWin = ft;
      for (let j = i - 1; j >= 0 && t - hourly[j].t <= 6 * H; j--) maxPrev = Math.max(maxPrev, hourly[j].ft);
      for (let j = i - 1; j >= 0 && t - hourly[j].t <= R.window_h * H; j--) maxWin = Math.max(maxWin, hourly[j].ft);
      const contiguous = i > 0 && t - hourly[i - 1].t <= 1.5 * H;
      run = maxWin - ft >= R.drop_ft ? (contiguous ? run + 1 : 1) : 0;
      const storm = rainByDate && run >= R.hours && rainNear(t) >= R.rain_in;
      if (maxPrev - ft > 1.5 || storm) {
        let k = i - 1;
        while (k > 0 && t - hourly[k - 1].t <= 12 * H && hourly[k - 1].ft > hourly[k].ft) k--;
        state = "open"; openedAt = hourly[k].t; run = 0;
        events.push({ t: openedAt, state, detected: t, rule: storm && !(maxPrev - ft > 1.5) ? "storm" : "fast drop" });
      }
    } else if (state === "open" && t - openedAt >= 2 * 86400000) {
      const win = [];
      for (let j = i; j >= 0 && t - hourly[j].t <= 48 * H; j--) win.push(hourly[j].ft);
      const spanOk = win.length >= 40;
      if (spanOk && Math.max(...win) - Math.min(...win) < 0.35) {
        state = "closed";
        events.push({ t: t - 48 * H, state, detected: t });
      }
    }
  }
  return events;
}

/**
 * Mouth closure outlook while the mouth is open (devereux-breach closure study, params.closure).
 * A daily logistic hazard: the chance the mouth closes on a day it starts open,
 *   logit h = intercept + c1 * months since Oct 1 + c2 * that day's highest predicted tide (ft NAVD88)
 *             + c3 * rain store,
 * where the rain store is ln(1 + s) and s carries each day's rain with a 5-day e-folding decay
 * (rain feeding the slough keeps the channel scoured). Later in the season and lower high tides
 * (neaps) raise the chance; recent rain lowers it.
 *  rainByDate: {date: inches} measured before today, forecast from today on. Past the last
 *              forecast day the store is held at its typical value for the month.
 *  highTideByDate: {date: ft} highest predicted tide of each Pacific day.
 * Returns the days ahead with each day's chance and the running chance it has closed, plus the
 * chance within 3 and 10 days, the 10/50/90% dates, and the likeliest closing window: the
 * stretch of low high tides (neap) the mouth is most likely to close in.
 */
export function closureOutlook({ today, rainByDate, highTideByDate, C }) {
  if (!C) return null;
  const a = Math.exp(-1 / C.rain_store_days);
  const dates = Object.keys(rainByDate).filter((d) => d < today).sort();
  let s = 0;
  // the store going into today, from the measured days (60 days is plenty for a 5-day decay)
  for (const d of dates.slice(-60)) s = s * a + (rainByDate[d] || 0);
  const out = [];
  let surv = 1;
  for (let k = 0; k < C.horizon_days; k++) {
    const d = addDays(today, k);
    const ht = highTideByDate[d];
    if (ht == null) break;
    const fc = rainByDate[d];
    let store;
    if (fc != null) { s = s * a + fc; store = Math.log1p(s); }
    else store = C.rain_store_monthly_mean[String(Number(d.slice(5, 7)))];
    const months = daysBetween(wyStart(d), d) / 30;
    const h = sigmoid(C.intercept + C.coef.months_since_oct1 * months + C.coef.high_tide_ft * ht + C.coef.rain_store * store);
    surv *= 1 - h;
    out.push({ date: d, p: h, closed_by: 1 - surv, high_tide_ft: ht, rain_store: store, rain_known: fc != null });
  }
  if (!out.length) return null;
  const by = (q) => out.find((r) => r.closed_by >= q)?.date ?? null;
  const within = (n) => (out[Math.min(n, out.length) - 1]?.closed_by ?? null);
  // neap windows: each neap day +-1 day, with the chance the mouth closes inside it
  const windows = [];
  for (let i = 1; i < out.length - 1; i++) {
    // a neap: the lowest high tide within 4 days either side (skips small day-to-day wobbles)
    const near = out.slice(Math.max(0, i - 4), i + 5).map((r) => r.high_tide_ft);
    if (i < 4 || i > out.length - 5 || out[i].high_tide_ft > Math.min(...near) || out[i].high_tide_ft === out[i - 1].high_tide_ft) continue;
    const i0 = Math.max(0, i - 1), i1 = Math.min(out.length - 1, i + 1);
    const before = i0 > 0 ? out[i0 - 1].closed_by : 0;
    windows.push({ from: out[i0].date, to: out[i1].date, neap: out[i].date, chance: out[i1].closed_by - before });
  }
  return {
    days: out,
    within_3: within(3), within_10: within(10),
    p10: by(0.1), median: by(0.5), p90: by(0.9),
    horizon_end: out.at(-1).date,
    windows,
    likeliest: windows.slice().sort((x, y) => y.chance - x.chance)[0] ?? null,
  };
}
