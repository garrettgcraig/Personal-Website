// Tests for Devereux breach-alert decisions (devereux/alerts.js).
// Run with: node --test tests/devereux-alerts.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { decideAlert, alertMessage, validEmail, ALERT } from "../devereux/alerts.js";

const LEVELS = [{ key: "low", label: "Low", min: 0 }, { key: "watch", label: "Watch", min: 0.02 }, { key: "warning", label: "Warning", min: 0.2 }, { key: "likely", label: "Likely", min: 0.5 }];
const status = (p, { mouth = "closed", date = "2026-11-20" } = {}) => ({
  today: "2026-11-18",
  mouth: { state: mouth },
  peak: { date, p, rain_in: 1.6 },
  stage: { sensor_now: { ft: 7.12 } },
  model: { alert_threshold: 0.02, levels: LEVELS },
});
const T = "2026-11-18T18:00:00Z";

test("alerts once when the outlook first reaches Watch", () => {
  const a = decideAlert({}, status(0.05), T);
  assert.equal(a.send, true);
  assert.equal(a.state.active, true);
  assert.match(a.alert.title, /Breach Watch: Possible Breach by Friday, Nov 20/);
  assert.doesNotMatch(a.alert.body, /%/);
  assert.match(a.alert.body, /7\.12 ft/);
  // still on watch 3 hours later: no repeat
  const b = decideAlert(a.state, status(0.3), T);
  assert.equal(b.send, false);
  assert.equal(b.state.active, true);
  assert.equal(b.state.p, 0.3);
});

test("no alert below Watch, or while the mouth is open", () => {
  assert.equal(decideAlert({}, status(ALERT - 0.001), T).send, false);
  assert.equal(decideAlert({}, status(0.9, { mouth: "open" }), T).send, false);
  assert.equal(decideAlert({}, { mouth: { state: "closed" }, peak: null }, T).send, false);
});

test("episode ends when the outlook falls well below Watch or the berm breaches, then can alert again", () => {
  const on = decideAlert({}, status(0.7), T).state;
  assert.equal(decideAlert(on, status(0.015), T).state.active, true, "a small dip keeps the episode");
  const off = decideAlert(on, status(0.005), T).state;
  assert.equal(off.active, false);
  assert.equal(decideAlert(off, status(0.03), T).send, true);
  assert.equal(decideAlert(on, status(0.9, { mouth: "open" }), T).state.active, false);
});

test("message names the level and says today when the peak is today", () => {
  assert.match(alertMessage(status(0.7, { date: "2026-11-18" })).title, /Breach Watch: Imminent Breach today/);
  assert.match(alertMessage(status(0.25)).title, /Likely to Breach/);
});

test("email validation", () => {
  assert.ok(validEmail("someone@example.com"));
  assert.ok(!validEmail("not an email"));
  assert.ok(!validEmail("a@b"));
  assert.ok(!validEmail(`${"x".repeat(250)}@example.com`));
  assert.ok(!validEmail(undefined));
});

test("alert email carries the level's sign, the days ahead, and what the level has meant", async () => {
  const { alertEmailHtml } = await import("../netlify/lib/devereux-delivery.mjs");
  const s = { ...status(0.3), outlook: ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23"].map((date, i) => ({ date, p: i === 2 ? 0.3 : 0.01, rain_in: i === 2 ? 1.6 : 0, stage_ft: 7 + i / 10, breach_level_ft: 9.6 })),
    model: { alert_threshold: 0.02, levels: LEVELS.map((l) => ({ ...l, caught: l.key === "low" ? null : 16, false_alarm_episodes: 2 })), levels_record: { breaches: 16 } } };
  const msg = alertMessage(s);
  assert.equal(msg.email.image, "https://garrettgcraig.com/devereux/media/email/sign-warning.jpg");
  assert.deepEqual(msg.email.days.map((d) => d.level), ["No Chance", "No Chance", "Likely", "No Chance", "No Chance"]);
  assert.match(msg.email.meaning, /Every one of the 16 recorded breaches reached Likely first/);
  const html = alertEmailHtml(msg, "https://example.test/unsub");
  assert.match(html, /sign-warning\.jpg/);
  assert.match(html, /2\.48 ft below the typical breach level|about 2\.5 ft below/);
});

test("breach-detected alert: once per opening, skipped when stale", async () => {
  const { decideBreachAlert, latestOpening, topicsOf, cleanTopics } = await import("../devereux/alerts.js");
  const now = Date.UTC(2026, 11, 1, 16);
  const op = { t: now - 3 * 3600000, detected: now - 600000, peak_ft: 8.6, now_ft: 7.1 };
  const a = decideBreachAlert({}, op, now);
  assert.equal(a.send, true);
  assert.match(a.alert.title, /breached/i);
  assert.match(a.alert.body, /dropped 1\.5 ft/);
  assert.equal(a.alert.kind, "breach");
  assert.equal(decideBreachAlert(a.state, { ...op, t: op.t + 3600000 }, now).send, false, "same opening");
  assert.equal(decideBreachAlert({}, { ...op, detected: now - 13 * 3600000 }, now).send, false, "old news");
  assert.equal(decideBreachAlert({}, null, now).send, false);
  // topics: old subscriptions get the forecast alert only
  assert.deepEqual(topicsOf({}), ["forecast"]);
  assert.deepEqual(topicsOf({ topics: ["breach"] }), ["breach"]);
  assert.deepEqual(cleanTopics(["breach", "junk", "forecast"]), ["forecast", "breach"]);
  assert.equal(cleanTopics([]), null);
  // latestOpening reads a breach in 5-minute readings: during a storm the quick rule sees it
  // within 45 minutes; with no rain the 1.5 ft fast-drop rule still does, about an hour later
  const M = 300000, t0 = now - 20 * 3600000, five = [];
  for (let k = 0; k < 12 * 12; k++) five.push({ t: t0 + k * M, ft: 8 + k * 0.004 });
  const top = five.at(-1);
  for (let k = 1; k <= 48; k++) five.push({ t: top.t + k * M, ft: top.ft - k * 0.06 });
  const wet = { "2026-11-30": 1, "2026-12-01": 1 };
  const q = latestOpening(five, wet, 0);
  assert.equal(q.rule, "quick");
  assert.ok(q.detected - top.t <= 45 * 60000, `quick rule within 45 min (got ${(q.detected - top.t) / 60000})`);
  const dry = latestOpening(five, {}, 0);
  assert.equal(dry.rule, "fast drop");
  assert.ok(dry.detected > q.detected);
});
