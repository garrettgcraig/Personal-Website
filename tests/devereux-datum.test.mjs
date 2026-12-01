import { test } from "node:test";
import assert from "node:assert/strict";
import { SHOW_FT, statusToShown, readingsToShown, stageRowsToShown, eventsToShown } from "../devereux/datum.js";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("statusToShown raises slough levels once, leaves differences, tides and the input alone", () => {
  const reading = { t: 1, ft: 9.4 };
  const row = { date: "2026-12-01", stage_ft: 9.5, model_stage_ft: 9.6, crest_ft: 9.9, max_level_ft: 9.4, breach_level_ft: 9.635, margin_ft: 0.3, below_breach_ft: 0.1, p: 0.9 };
  const status = {
    stage: { latest_reading: reading, sensor_now: reading, sensor_hourly: [reading], sensor_daily: [{ date: "d", ft: 9 }], readings: [{ date: "d", ft: 5 }],
      series: [{ date: "d", ft: 9.5, lo: 9, hi: 10, breach_level_ft: 9.635 }], today_est_ft: 9.5, crest_today_ft: 9.9, breach_level_today_ft: 9.635, crest_floor_ft: 8 },
    outlook: [row], peak: row, peak_heavy: { date: "d", p: 1, stage_ft: 9.7 },
    recent: { tides: { observed: [{ t: "x", ft: 5 }] }, waves: { latest: { hs_ft: 4 } } },
    model: { breach_levels: { mature_min_ft: 9.28, mature_max_ft: 10.44, mature_median_ft: 9.635, mature_n: 6, events: [{ peak_ft: 9.28 }] } },
  };
  const s = statusToShown(status);
  near(s.stage.sensor_now.ft, 9.4 + SHOW_FT);
  near(s.stage.latest_reading.ft, 9.4 + SHOW_FT);
  near(s.stage.sensor_hourly[0].ft, 9.4 + SHOW_FT);
  near(s.stage.series[0].lo, 9 + SHOW_FT);
  near(s.outlook[0].breach_level_ft, 9.635 + SHOW_FT);
  near(s.peak.stage_ft, 9.5 + SHOW_FT);
  near(s.peak.margin_ft, 0.3);
  near(s.peak.below_breach_ft, 0.1);
  near(s.peak_heavy.stage_ft, 9.7 + SHOW_FT);
  near(s.model.breach_levels.mature_median_ft, 9.635 + SHOW_FT);
  assert.equal(s.model.breach_levels.mature_n, 6);
  near(s.model.breach_levels.events[0].peak_ft, 9.28 + SHOW_FT);
  near(s.recent.tides.observed[0].ft, 5);
  near(s.recent.waves.latest.hs_ft, 4);
  near(status.stage.sensor_now.ft, 9.4); // input untouched
});

test("static data helpers shift slough levels only", () => {
  near(readingsToShown([{ t: 1, ft: 8 }])[0].ft, 8 + SHOW_FT);
  const [r] = stageRowsToShown([["2026-11-17", 6.31, 6.32, "L"]]);
  near(r[1], 6.31 + SHOW_FT); near(r[2], 6.32 + SHOW_FT); assert.equal(r[3], "L");
  const j = eventsToShown({ events: [{ peak_level_ft: 9, tide_high_ft: 7 }], examples: [{ hourly: [["t", 4.6, 6.6, 5.4]] }] });
  near(j.events[0].peak_level_ft, 9 + SHOW_FT); near(j.events[0].tide_high_ft, 7);
  near(j.examples[0].hourly[0][1], 4.6 + SHOW_FT); near(j.examples[0].hourly[0][2], 6.6);
});
