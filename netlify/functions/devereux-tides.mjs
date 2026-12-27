// GET /devereux/api/tides?from=YYYY-MM: hourly observed and predicted tide from that month through
// the forecast, for the level chart's tide layer (see netlify/lib/devereux-tides.mjs).
import { getStore } from "@netlify/blobs";
import { recentTides } from "../lib/devereux-tides.mjs";

export default async (req) => {
  if (req.method !== "GET") return new Response("Not found", { status: 404 });
  let blobs = null;
  try { blobs = getStore({ name: "devereux" }); } catch { /* no saved copies: fetch every month */ }
  const out = await recentTides(new URL(req.url).searchParams.get("from"), { blobs });
  if (!out) return new Response("Bad request", { status: 400 });
  const empty = out.predicted.every((v) => v == null) && out.observed.every((v) => v == null);
  return new Response(JSON.stringify(out), {
    status: empty ? 502 : 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": out.complete ? "public, max-age=300" : "no-store",
      ...(out.complete ? { "Netlify-CDN-Cache-Control": "public, s-maxage=600, stale-while-revalidate=3600" } : {}),
    },
  });
};

export const config = { path: "/devereux/api/tides" };
