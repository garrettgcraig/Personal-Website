// Netlify function behind "Buy a print" on the photography pages.
//   GET  /api/prints  what is for sale: {open, options}
//   POST /api/prints  {photo, size} -> {url} of a Stripe Checkout page
//
// Needs one environment variable in Netlify (Site configuration > Environment variables):
//   STRIPE_PRINTS_KEY  a Stripe secret key with one custom permission, Checkout Sessions: Write.
//                      Without it the pages show no buy button. A test key works
//                      on deploy previews only.
import albums from "../../data/photos.json" with { type: "json" };
import options from "../../data/prints.json" with { type: "json" };
import { checkout, isOpen } from "../lib/prints.mjs";

const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const reply = (status, json) => new Response(JSON.stringify(json), { status, headers });

export default async (req, context) => {
  const key = Netlify.env.get("STRIPE_PRINTS_KEY");
  const production = context.deploy?.context === "production";
  if (req.method === "GET") {
    return reply(200, isOpen(key, production) ? { open: true, options } : { open: false });
  }
  if (req.method !== "POST") return reply(405, { error: "Not allowed." });
  let body;
  try {
    body = await req.json();
  } catch {
    return reply(400, { error: "Bad request." });
  }
  const out = await checkout(body, { key, production, origin: new URL(req.url).origin, albums, options, fetch });
  return reply(out.status, out.json);
};

export const config = {
  path: "/api/prints",
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
