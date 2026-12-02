// Breach-alert logic for the Devereux page. Pure functions: no network, no storage.
// netlify/functions/devereux-alert-check.mjs runs decideAlert() every hour on the
// live status and sends whatever it returns to push and email subscribers.

// Alerts go out at the Breach Watch "watch" level: the lowest level that every recorded
// breach (measured-level seasons) reached first. The cut comes from the status document
// (status.model.alert_threshold, from model-params.json); this is the fallback.
export const ALERT = 0.02;
const cut = (status) => status?.model?.alert_threshold ?? ALERT;

/**
 * Decide whether to alert. One alert per episode: an episode starts the first time any day
 * in the 10-day outlook reaches Possible (the "watch" key) while the mouth is closed, and ends when the
 * mouth opens or the outlook falls below half the Possible cutoff. Returns {send, state, alert}.
 *  prev:   {active, since, peak_date, p} from the last run (or {} on the first)
 *  status: the /devereux/api/status document
 */
export function decideAlert(prev, status, nowIso) {
  const closed = status?.mouth?.state === "closed";
  const peak = status?.peak;
  const p = peak?.p ?? 0;
  if (prev?.active) {
    if (!closed || !peak || p < cut(status) / 2) return { send: false, state: { active: false, ended: nowIso } };
    return { send: false, state: { ...prev, p: Math.max(prev.p ?? 0, p) } };
  }
  if (closed && peak && p >= cut(status)) {
    return {
      send: true,
      state: { active: true, since: nowIso, peak_date: peak.date, p },
      alert: alertMessage(status),
    };
  }
  return { send: false, state: { active: false } };
}

const PAGE = "https://garrettgcraig.com/devereux/";

function niceDay(iso) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" });
}

const LEVELS = [{ key: "low", label: "No Chance", min: 0 }, { key: "watch", label: "Possible", min: 0.13 }, { key: "warning", label: "Likely", min: 0.2 }, { key: "likely", label: "Imminent", min: 0.5 }];

/** Text for push and email. Levels, not percentages: the score ranks risk but isn't a calibrated chance. */
export function alertMessage(status) {
  const pk = status.peak;
  const levels = status.model?.levels || LEVELS;
  const found = [...levels].reverse().find((l) => pk.p >= l.min) || levels[0];
  const lv = { ...found, label: LEVELS.find((l) => l.key === found.key)?.label ?? found.label };
  const rain = pk.rain_in != null && pk.rain_in >= 0.1 ? `, with ${pk.rain_in.toFixed(2)} in of rain forecast` : "";
  const ft = status.stage?.sensor_now?.ft ?? status.stage?.today_est_ft;
  const when = pk.date === status.today ? "today" : `by ${niceDay(pk.date)}`;
  const phrase = { low: "No Chance of Breach", watch: "Possible Breach", warning: "Likely to Breach", likely: "Imminent Breach" }[lv.key] ?? lv.label;
  const title = `Devereux Slough Breach Watch: ${phrase} ${when}`;
  const body = `Breach Watch for ${niceDay(pk.date)}: ${phrase}${rain}. Every recorded breach got at least a Possible Breach call first.`
    + (ft != null ? ` The slough is at ${ft.toFixed(2)} ft now.` : "");
  // the email states the slough's level in its own line, so its lead leaves it out
  const lead = `Breach Watch for ${niceDay(pk.date)}: ${phrase}${rain}. Every recorded breach got at least a Possible Breach call first.`;
  return { title, body, url: PAGE, email: { lead, ...emailDetails(status, lv, phrase, ft) } };
}

const SHORT = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

/** Extra content for the email only: the sign image, the slough now, and the days ahead. */
function emailDetails(status, lv, phrase, ft) {
  const levels = status.model?.levels || LEVELS;
  const levelOf = (p) => { const f = [...levels].reverse().find((l) => p >= l.min) || levels[0]; return LEVELS.find((l) => l.key === f.key)?.label ?? f.label; };
  const n = status.model?.levels_record?.breaches;
  const rec = levels.find((l) => l.key === lv.key);
  const fa = rec?.false_alarm_episodes;
  const meaning = rec?.caught != null && n
    ? `${rec.caught === n ? `Every one of the ${n}` : `${rec.caught} of ${n}`} recorded breaches reached ${lv.label} first`
      + (fa != null ? `, and it came up ${fa === 0 ? "with no false alarms" : `${fa === 1 ? "once" : `${fa} times`} without a breach`} over the record.` : ".")
    : "";
  const today = status.today;
  const ahead = (status.outlook || []).filter((r) => r.date >= today);
  const last = ahead.findIndex((r) => r.date === status.peak.date);
  const days = ahead.slice(0, Math.min(ahead.length, Math.max(5, last + 2), 10)).map((r) => ({
    day: r.date === today ? "Today" : SHORT(r.date),
    rain_in: r.rain_in, stage_ft: r.stage_ft, level: levelOf(r.p ?? 0),
  }));
  const bl = ahead[0]?.breach_level_ft;
  return { key: lv.key, phrase, image: `${PAGE}media/email/sign-${lv.key}.jpg`, meaning, slough_ft: ft ?? null, breach_level_ft: bl ?? null, days };
}

// ------------------------------------------------------------- breach detected
import { FIRST_RULE, detectMouthEvents, quickBreach, rollingHourly } from "./model.js";

/**
 * The first breach the rules find in the sensor's recent 5-minute readings, starting from a
 * closed mouth: the quick rule on 15-minute averages, or the hourly rule on hour-long averages
 * (for slow breaches), whichever saw it first. Before the season's first breach
 * (firstOfSeason), FIRST_RULE's smaller fall counts too. rainByDate: measured rain {date: in};
 * afterMs: ignore openings at or before this time. Returns {t, detected, peak_ft, now_ft, rule} or null.
 */
export function latestOpening(readings, rainByDate, afterMs = 0, firstOfSeason = false) {
  const qs = [quickBreach(readings, rainByDate, afterMs), firstOfSeason ? quickBreach(readings, rainByDate, afterMs, FIRST_RULE) : null].filter(Boolean);
  const quick = qs.sort((a, b) => a.detected - b.detected)[0] ?? null;
  const hourly = rollingHourly(readings);
  const ev = detectMouthEvents(hourly, "closed", rainByDate).find((e) => e.state === "open" && e.t > afterMs);
  // a rolling hourly point is stamped at its window's start; it is known an hour later
  const slow = ev ? { t: ev.t, detected: ev.detected + 3600000, peak_ft: hourly.find((h) => h.t === ev.t)?.ft ?? null, now_ft: readings.at(-1)?.ft ?? null, rule: ev.rule } : null;
  if (!quick) return slow;
  if (!slow) return quick;
  return quick.detected <= slow.detected ? quick : slow;
}

/** Measured rain by date from a status document: the past 30 days plus today so far. */
export function measuredFromStatus(status) {
  const out = {};
  for (const r of status?.recent?.rain || []) if (r.rain_in != null) out[r.date] = r.rain_in;
  const t = (status?.outlook || []).find((r) => r.date === status.today);
  if (status?.today) out[status.today] = t?.so_far_in ?? 0;
  return out;
}
// Alert topics a subscriber can pick. Subscriptions saved before topics existed get "forecast".
export const TOPICS = ["forecast", "breach"];
export const topicsOf = (sub) => (Array.isArray(sub?.topics) && sub.topics.length ? sub.topics : ["forecast"]);
export function cleanTopics(t) {
  const out = TOPICS.filter((k) => Array.isArray(t) && t.includes(k));
  return out.length ? out : null;
}

const timeText = (ms) => new Date(ms).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "long", hour: "numeric", minute: "2-digit" });

/**
 * Decide whether to send a breach-detected alert. One per opening: an opening within 3 days
 * of the last one alerted counts as the same. Openings detected more than maxAgeH hours ago
 * are skipped, so a late or restarted check doesn't send old news.
 *  prev:    {sent_for} (epoch ms of the last breach alerted) or {}
 *  opening: {t, detected, peak_ft, now_ft} (epoch ms; levels in ft) or null
 */
export function decideBreachAlert(prev, opening, nowMs, maxAgeH = 12) {
  if (!opening) return { send: false };
  if (prev?.sent_for != null && Math.abs(opening.t - prev.sent_for) < 3 * 86400000) return { send: false };
  if (nowMs - opening.detected > maxAgeH * 3600000) return { send: false };
  return { send: true, state: { sent_for: opening.t, sent_at: new Date(nowMs).toISOString() }, alert: breachMessage(opening) };
}

/** Text for push and email when the live level shows the mouth has opened. */
export function breachMessage(o) {
  const fell = o.peak_ft != null && o.now_ft != null ? o.peak_ft - o.now_ft : null;
  const title = "Devereux Slough has breached!";
  const body = `The live water-level sensor shows the mouth opened around ${timeText(o.t)}`
    + (fell != null ? `: the slough peaked at ${o.peak_ft.toFixed(2)} ft and has dropped ${fell.toFixed(1)} ft since.` : ".")
    + " The slough is now tidal. This was detected automatically, so check in person before heading out.";
  return { title, body, url: PAGE, kind: "breach" };
}

/** A test message, for checking delivery after setup. */
export function testMessage() {
  return { title: "Devereux Slough alerts are working", body: "This is a test. You'll get a message like this when the 10-day outlook first shows a Possible Breach or higher.", url: PAGE };
}

// Plain, permissive email check: one @, a dot in the domain, no spaces, sane length.
export function validEmail(s) {
  return typeof s === "string" && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

/**
 * Early breach notices, softer than the breach alert, on days a breach is in the forecast.
 * A breach starts with the slough easing off its peak a few hundredths of a foot per reading
 * before it falls fast, so three 5-minute readings in a row, each lower than the one before,
 * send "may be breaching". A further fall of worse_ft sends "still looks like a breach"; the
 * level returning to its peak, or cancel_h hours without either, sends "false alarm", and none
 * starts again for cooldown_h hours. The
 * breach alert itself is unchanged and ends the sequence.
 * Only when the day's or the previous day's breach chance reaches Possible and either it has
 * rained in the last rain_h hours or the peak reached the day's breach level.
 * Backtest on the CCBER 15-minute logger records (2018-2025, 11 breaches): with this gate,
 * three falling readings caught 9 of 11, and its only triggers outside a breach were the two
 * days in March 2023 when the record already looks tidal.
 */
export const EARLY_RULE = { falls: 3, min_drop_ft: 0.005, gap_min: 8, p_min: 0.13, rain_h: 12, worse_ft: 0.1, back_ft: 0.005, cancel_h: 3, cooldown_h: 2 };

/** The gate: gate = {p_today, p_yesterday, last_wet_ms, breach_level_ft}, peakFt on the model's datum. */
export function earlyGateOpen(gate, peakFt, nowMs, R = EARLY_RULE) {
  if (Math.max(gate?.p_today ?? 0, gate?.p_yesterday ?? 0) < R.p_min) return false;
  const rain = gate?.last_wet_ms != null && nowMs - gate.last_wet_ms <= R.rain_h * 3600000;
  const level = gate?.breach_level_ft != null && peakFt != null && peakFt >= gate.breach_level_ft;
  return rain || level;
}

/** The newest falls+1 readings each lower than the one before: {peak_t, peak_ft, now_t, now_ft} or null. */
export function fallingRun(readings, R = EARLY_RULE) {
  const w = readings.slice(-(R.falls + 1));
  if (w.length < R.falls + 1) return null;
  for (let i = 1; i < w.length; i++) if (!(w[i].ft < w[i - 1].ft) || w[i].t - w[i - 1].t > R.gap_min * 60000) return null;
  if (w[0].ft - w.at(-1).ft < R.min_drop_ft) return null;
  return { peak_t: w[0].t, peak_ft: w[0].ft, now_t: w.at(-1).t, now_ft: w.at(-1).ft };
}

const fmtFt = (v, show) => (v + show).toFixed(2);

/**
 * Next step of the early notices. prev: {stage: "may"|"still"|"ended", peak_t, peak_ft, at} or {}.
 * readings on the model's datum; show = the display offset for message text.
 * Returns {send, state, alert} (send false: state may still change).
 */
export function decideEarly(prev, readings, gate, nowMs, show = 0, R = EARLY_RULE) {
  const last = readings.at(-1);
  if (!last) return { send: false, state: prev };
  const active = prev?.stage === "may" || prev?.stage === "still";
  if (active) {
    const fell = prev.peak_ft - last.ft;
    if (last.ft >= prev.peak_ft - R.back_ft || (prev.stage === "may" && nowMs - prev.at > R.cancel_h * 3600000 && fell < R.worse_ft)) {
      const state = { ...prev, stage: "ended", ended: "false alarm", at: nowMs };
      return { send: true, state, alert: { kind: "breach-early", url: PAGE, title: "False alarm: Devereux Slough isn't breaching",
        body: `The slough stopped falling at ${fmtFt(last.ft, show)} ft, ${fell <= 0 ? "back at" : `${Math.max(fell, 0).toFixed(2)} ft below`} its ${fmtFt(prev.peak_ft, show)} ft peak. The mouth looks closed, and the watch goes on.` } };
    }
    if (prev.stage === "may" && fell >= R.worse_ft) {
      const state = { ...prev, stage: "still", at: nowMs };
      return { send: true, state, alert: { kind: "breach-early", url: PAGE, title: "Devereux Slough still looks like it's breaching",
        body: `The slough is ${fell.toFixed(2)} ft below its ${fmtFt(prev.peak_ft, show)} ft peak at ${timeText(prev.peak_t)} and still falling. A breach looks to be under way. You'll get another alert once it's clear.` } };
    }
    return { send: false, state: prev };
  }
  if (prev?.stage === "ended" && nowMs - prev.at < R.cooldown_h * 3600000) return { send: false, state: prev };
  const run = fallingRun(readings, R);
  if (!run || (prev?.peak_t != null && run.peak_t <= prev.peak_t) || !earlyGateOpen(gate, run.peak_ft, nowMs, R)) return { send: false, state: prev };
  const state = { stage: "may", peak_t: run.peak_t, peak_ft: run.peak_ft, at: nowMs };
  return { send: true, state, alert: { kind: "breach-early", url: PAGE, title: "Devereux Slough may be breaching",
    body: `The slough has dropped for ${R.falls} readings in a row since ${fmtFt(run.peak_ft, show)} ft at ${timeText(run.peak_t)}, the way it does as the mouth starts to open. It may be a false alarm; you'll hear either way.` } };
}
