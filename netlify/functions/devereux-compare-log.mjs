// Read-only access to the Apple vs GEFS forecast log (see devereux-forecast-log.mjs) and the
// event log (statuses as issued, 5-minute levels, radar rain; see devereux-event-log.mjs), for scoring.
//   /devereux/api/compare-log                         list of saved forecasts
//   /devereux/api/compare-log?prefix=event-log/...    list of event-log keys under that prefix
//   /devereux/api/compare-log?key=<key>               one saved item
import { store } from "../lib/devereux-gefs.mjs";

const PREFIXES = ["compare-log/", "event-log/"];
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "cache-control": "public, max-age=600" },
});

export default async (req) => {
  const blobs = store();
  if (!blobs) return json({ error: "store unavailable" }, 503);
  const key = new URL(req.url).searchParams.get("key");
  if (key) {
    if (!PREFIXES.some((p) => key.startsWith(p))) return json({ error: "bad key" }, 400);
    const v = await blobs.get(key, { type: "json" }).catch(() => null);
    return v ? json(v) : json({ error: "not found" }, 404);
  }
  const q = new URL(req.url).searchParams.get("prefix") || PREFIXES[0];
  if (!PREFIXES.some((p) => q.startsWith(p))) return json({ error: "bad prefix" }, 400);
  const { blobs: list } = await blobs.list({ prefix: q });
  return json({ keys: list.map((b) => b.key).sort() });
};

export const config = { path: "/devereux/api/compare-log" };
