// Scheduled hourly (production deploys only): rebuild the Devereux status and,
// the first time the 10-day outlook shows Possible Breach or higher on the Breach Watch dial, alert push and email subscribers.
// One alert per episode; see devereux/alerts.js. State lives in Netlify Blobs.
// Also saves the mouth state and measured rain for the 10-minute breach check
// (devereux-breach-check.mjs), saves the status as issued (event-log/status/), and sends its breach alert if that check missed one the status found.
import { decideAlert, decideBreachAlert, measuredFromStatus } from "../../devereux/alerts.js";
import { buildStatus } from "./devereux-api.mjs";
import { SHOW_FT, statusToShown } from "../../devereux/datum.js";
import { broadcast, store } from "../lib/devereux-delivery.mjs";
import { store as siteStore } from "../lib/devereux-gefs.mjs";
import { logBreachAlert, recordLiveBreach } from "./devereux-event-log.mjs";

export default async () => {
  const s = store();
  const prev = (await s.get("state", { type: "json" })) || {};
  // levels as the page shows them (the sensor's own datum), for alert text and the event log
  const status = statusToShown(await buildStatus());
  const now = new Date().toISOString();
  // keep every hourly status as issued, so a storm's forecasts can be checked against what happened
  try { await siteStore()?.setJSON(`event-log/status/${now.slice(0, 16)}`, status); } catch (e) { console.log(`event-log: ${e.message}`); }
  // once a breach day is over, score that breach as the page showed it, for the Model tab
  const scored = await recordLiveBreach(siteStore(), status, SHOW_FT);
  const d = decideAlert(prev, status, now);
  let result = null;
  if (d.send) result = await broadcast(d.alert);
  // what the early breach notices need (devereux-breach-check.mjs): today's and yesterday's breach chance,
  // the last wet hour, and today's breach level on the model's datum
  const pToday = (status.outlook || []).find((r) => r.date === status.today)?.p ?? null;
  const pg = prev.mouth?.gate;
  const gate = { date: status.today, p_today: pToday, p_yesterday: pg?.date === status.today ? pg.p_yesterday : pg?.date ? pg.p_today : null,
    last_wet_ms: status.recent?.last_wet_hour_at ? Date.parse(status.recent.last_wet_hour_at) : null,
    breach_level_ft: status.stage?.breach_level_today_ft != null ? status.stage.breach_level_today_ft - SHOW_FT : null };
  const mouth = status.mouth ? { state: status.mouth.state, since: status.mouth.since, first_of_season: Boolean(status.mouth.first_of_season), rain: measuredFromStatus(status), gate } : null;
  await s.setJSON("state", { ...d.state, mouth, checked: now, last_peak: status.peak ? { date: status.peak.date, p: status.peak.p } : null, ...(result ? { last_send: { at: now, result } } : {}) });

  // breach detected by the status's own reading of the live sensor
  let breach = null;
  const m = status.mouth;
  if (m?.state === "open" && m.time && m.detected_at) {
    const t = Date.parse(m.time);
    const hr = status.stage?.sensor_hourly || [];
    const opening = { t, detected: Date.parse(m.detected_at), peak_ft: hr.find((h) => Math.abs((typeof h.t === "number" ? h.t : Date.parse(h.t)) - t) <= 1800000)?.ft ?? null, now_ft: status.stage?.sensor_now?.ft ?? null };
    const b = decideBreachAlert((await s.get("breach", { type: "json" })) || {}, opening, Date.now());
    if (b.send) {
      await s.setJSON("breach", b.state);
      breach = await broadcast(b.alert, "breach");
      await s.setJSON("breach", { ...b.state, result: breach, via: "hourly check" });
      await logBreachAlert(siteStore(), { via: "hourly check", sent_at: new Date().toISOString(), opening, result: breach });
    }
  }
  console.log(JSON.stringify({ send: d.send, peak: status.peak?.p, mouth: status.mouth?.state, result, breach, scored }));
};

export const config = { schedule: "5 * * * *" };
