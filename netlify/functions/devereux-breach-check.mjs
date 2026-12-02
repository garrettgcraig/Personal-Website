// Scheduled every 5 minutes, the sensor's reporting interval (production deploys only): while the mouth is closed, look at the
// live water-level sensor's 5-minute readings from the last day and a half for a breach
// (QUICK_RULE, FIRST_RULE and BREACH_RULE in devereux/model.js)
// and alert subscribers who asked to hear the moment it breaches. The hourly status check
// (devereux-alert-check.mjs) saves the mouth state and the measured rain this reads, and sends
// the same alert itself if this check missed it. One alert per opening. Every run is kept in
// the event log (event-log/breach-check/), with the newest reading it saw, so a late alert can be traced.
import { decideBreachAlert, decideEarly, latestOpening } from "../../devereux/alerts.js";
import { sensor } from "./devereux-api.mjs";
import { SHOW_FT } from "../../devereux/datum.js";
import { broadcast, store } from "../lib/devereux-delivery.mjs";
import { store as siteStore } from "../lib/devereux-gefs.mjs";
import { logBreachAlert, logBreachCheck } from "./devereux-event-log.mjs";

const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);

export default async () => {
  const runAt = Date.now();
  const s = store();
  const log = siteStore();
  const st = (await s.get("state", { type: "json" })) || {};
  if (st.mouth?.state !== "closed") {
    await logBreachCheck(log, [runAt, st.mouth?.state ?? "unknown", null, null, null, null, false], runAt);
    return console.log(JSON.stringify({ skip: `mouth ${st.mouth?.state ?? "unknown"}` }));
  }
  let readings;
  try { readings = await sensor(1.5, 5); } // the sensor's 5-minute readings
  catch (e) {
    await logBreachCheck(log, [runAt, "closed", null, null, null, `error: ${e.message}`, false], runAt);
    throw e;
  }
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
    await logBreachAlert(log, { via: "5-minute check", sent_at: new Date().toISOString(), opening, result });
  }
  // the softer early notices on forecast breach days; the breach alert ends them
  const early = (await s.get("early", { type: "json" })) || {};
  let earlyResult = null;
  if (d.send || found) {
    if (early.stage === "may" || early.stage === "still") await s.setJSON("early", { ...early, stage: "ended", ended: "breached", at: runAt });
  } else {
    const e = decideEarly(early, readings, st.mouth.gate, runAt, SHOW_FT);
    if (e.send) {
      await s.setJSON("early", e.state);
      earlyResult = await broadcast(e.alert, "breach");
      await logBreachAlert(log, { via: `early: ${e.state.stage === "ended" ? e.state.ended : e.state.stage}`, sent_at: new Date().toISOString(), alert: e.alert, result: earlyResult });
    } else if (e.state !== early) await s.setJSON("early", e.state);
  }
  const last = readings.at(-1);
  await logBreachCheck(log, [runAt, "closed", last?.t ?? null, r3(last?.ft), found?.detected ?? null, found?.rule ?? null, d.send], runAt);
  console.log(JSON.stringify({ opening, send: d.send, result, early: earlyResult, newest_reading: last?.t ?? null }));
};

export const config = { schedule: "*/5 * * * *" };
