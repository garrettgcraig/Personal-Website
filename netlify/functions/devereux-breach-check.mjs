// Scheduled every 5 minutes, the sensor's reporting interval (production deploys only): while the mouth is closed, look at the
// live water-level sensor's 5-minute readings from the last day and a half for a breach
// (QUICK_RULE and BREACH_RULE in devereux/model.js) (BREACH_RULE in devereux/model.js)
// and alert subscribers who asked to hear the moment it breaches. The hourly status check
// (devereux-alert-check.mjs) saves the mouth state and the measured rain this reads, and sends
// the same alert itself if this check missed it. One alert per opening.
import { decideBreachAlert, latestOpening } from "../../devereux/alerts.js";
import { sensor } from "./devereux-api.mjs";
import { SHOW_FT } from "../../devereux/datum.js";
import { broadcast, store } from "../lib/devereux-delivery.mjs";

export default async () => {
  const s = store();
  const st = (await s.get("state", { type: "json" })) || {};
  if (st.mouth?.state !== "closed") return console.log(JSON.stringify({ skip: `mouth ${st.mouth?.state ?? "unknown"}` }));
  const readings = await sensor(1.5, 5); // the sensor's 5-minute readings
  const found = latestOpening(readings, st.mouth.rain || {}, Date.parse(`${st.mouth.since}T00:00:00-08:00`), Boolean(st.mouth.first_of_season));
  // the rules run on the model's datum; the alert quotes levels as the page shows them
  const opening = found && { ...found, peak_ft: found.peak_ft != null ? found.peak_ft + SHOW_FT : null, now_ft: found.now_ft != null ? found.now_ft + SHOW_FT : null };
  const prev = (await s.get("breach", { type: "json" })) || {};
  const d = decideBreachAlert(prev, opening, Date.now());
  let result = null;
  if (d.send) {
    await s.setJSON("breach", d.state); // first, so an overlapping run doesn't send it twice
    result = await broadcast(d.alert, "breach");
    await s.setJSON("breach", { ...d.state, result, via: "5-minute check" });
  }
  console.log(JSON.stringify({ opening, send: d.send, result }));
};

export const config = { schedule: "*/5 * * * *" };
