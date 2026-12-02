// Scheduled hourly (production deploys only): rebuild the Devereux status and,
// the first time the 10-day outlook shows Possible Breach or higher on the Breach Watch dial, alert push and email subscribers.
// One alert per episode; see devereux/alerts.js. State lives in Netlify Blobs.
// Also saves the mouth state and measured rain for the 10-minute breach check
// (devereux-breach-check.mjs), saves the status as issued (event-log/status/), and sends its breach alert if that check missed one the status found.
import { decideAlert, decideBreachAlert, measuredFromStatus } from "../../devereux/alerts.js";
import { buildStatus } from "./devereux-api.mjs";
import { statusToShown } from "../../devereux/datum.js";
import { broadcast, store } from "../lib/devereux-delivery.mjs";
import { store as siteStore } from "../lib/devereux-gefs.mjs";
import { logBreachAlert } from "./devereux-event-log.mjs";

export default async () => {
  const s = store();
  const prev = (await s.get("state", { type: "json" })) || {};
  // levels as the page shows them (the sensor's own datum), for alert text and the event log
  const status = statusToShown(await buildStatus());
  const now = new Date().toISOString();
  // keep every hourly status as issued, so a storm's forecasts can be checked against what happened
  try { await siteStore()?.setJSON(`event-log/status/${now.slice(0, 16)}`, status); } catch (e) { console.log(`event-log: ${e.message}`); }
  const d = decideAlert(prev, status, now);
  let result = null;
  if (d.send) result = await broadcast(d.alert);
  const mouth = status.mouth ? { state: status.mouth.state, since: status.mouth.since, first_of_season: Boolean(status.mouth.first_of_season), rain: measuredFromStatus(status) } : null;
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
  console.log(JSON.stringify({ send: d.send, peak: status.peak?.p, mouth: status.mouth?.state, result, breach }));
};

export const config = { schedule: "5 * * * *" };
