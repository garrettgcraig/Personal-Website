// What the print-order functions need from Netlify: settings, storage and email.
//
// Environment variables (Netlify site settings), besides STRIPE_PRINTS_KEY:
//   WHCC_API_KEY        a WHCC key: a live one for Production, a test one for Deploy Previews
//   FLICKR_API_KEY, FLICKR_API_SECRET, FLICKR_OAUTH_TOKEN, FLICKR_OAUTH_TOKEN_SECRET
//                       read-only sign-in for the full-size files (scripts/flickr_by_date.py auth)
//   PRINTS_EMAIL_TO     where to write when an order needs a person
//   RESEND_API_KEY, DEVEREUX_EMAIL_FROM  shared with the Devereux alerts
// Nothing is sent to the lab until all of them are set.
import { getStore } from "@netlify/blobs";
import albums from "../../data/photos.json" with { type: "json" };
import options from "../../data/prints.json" with { type: "json" };

const env = (name) => Netlify.env.get(name) || "";

export function world(context) {
  const production = context.deploy?.context === "production";
  const sender = env("DEVEREUX_EMAIL_FROM").match(/[^<>\s]+@[^<>\s]+/)?.[0];
  return {
    production,
    // Previews keep their own records, so a pretend order never touches a real one.
    store: getStore({ name: production ? "print-orders" : "print-orders-test", consistency: "strong" }),
    origin: production ? "https://garrettgcraig.com" : `https://${context.deploy.id}--${context.site.name}.netlify.app`,
    stripeKey: env("STRIPE_PRINTS_KEY"),
    labKey: env("WHCC_API_KEY"),
    emailTo: sender && env("RESEND_API_KEY") && env("PRINTS_EMAIL_TO"),
    flickr: {
      key: env("FLICKR_API_KEY"), secret: env("FLICKR_API_SECRET"),
      token: env("FLICKR_OAUTH_TOKEN"), tokenSecret: env("FLICKR_OAUTH_TOKEN_SECRET"),
    },
    albums, options, fetch,
    now: Math.floor(Date.now() / 1000),
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    async email({ subject, text }) {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: `Print orders <${sender}>`, to: env("PRINTS_EMAIL_TO"), subject, text }),
      });
      if (!r.ok) throw new Error(`Resend ${r.status}`);
    },
  };
}
