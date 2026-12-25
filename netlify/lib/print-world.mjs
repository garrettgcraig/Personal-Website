// What the print-order functions need from Netlify: settings, storage and email.
//
// Environment variables (Netlify site settings), besides STRIPE_PRINTS_KEY:
//   WHCC_API_KEY        a WHCC key: a live one for Production, a test one for Deploy Previews
//   FLICKR_API_KEY, FLICKR_API_SECRET, FLICKR_OAUTH_TOKEN, FLICKR_OAUTH_TOKEN_SECRET
//                       read-only sign-in for the full-size files (scripts/flickr_by_date.py auth)
//   PRINTS_EMAIL_TO     where to write when an order needs a person, and where buyers' replies go
//   RESEND_API_KEY      shared with the Devereux alerts
// Nothing is sent to the lab until all of them are set.
import { getStore } from "@netlify/blobs";
import albums from "../../data/photos.json" with { type: "json" };
import options from "../../data/prints.json" with { type: "json" };

// To send from prints@garrettgcraig.com instead, first verify garrettgcraig.com in Resend.
const SENDER = "prints@alerts.garrettgcraig.com";

const env = (name) => Netlify.env.get(name) || "";

export function world(context) {
  const production = context.deploy?.context === "production";
  const send = async ({ name, to, subject, text, key }) => {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env("RESEND_API_KEY")}`,
        "Content-Type": "application/json",
        ...(key && { "Idempotency-Key": key }), // the same email never goes out twice
      },
      body: JSON.stringify({
        from: `${name} <${SENDER}>`, to, reply_to: env("PRINTS_EMAIL_TO"),
        subject: production ? subject : `[Test] ${subject}`, text,
      }),
    });
    if (!r.ok) throw new Error(`Resend ${r.status}`);
  };
  return {
    production,
    // Previews keep their own records, so a pretend order never touches a real one.
    store: getStore({ name: production ? "print-orders" : "print-orders-test", consistency: "strong" }),
    origin: production ? "https://garrettgcraig.com" : `https://${context.deploy.id}--${context.site.name}.netlify.app`,
    stripeKey: env("STRIPE_PRINTS_KEY"),
    labKey: env("WHCC_API_KEY"),
    emailTo: env("RESEND_API_KEY") && env("PRINTS_EMAIL_TO"),
    flickr: {
      key: env("FLICKR_API_KEY"), secret: env("FLICKR_API_SECRET"),
      token: env("FLICKR_OAUTH_TOKEN"), tokenSecret: env("FLICKR_OAUTH_TOKEN_SECRET"),
    },
    albums, options, fetch,
    now: Math.floor(Date.now() / 1000),
    wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    email: (message) => send({ name: "Print orders", ...message, to: env("PRINTS_EMAIL_TO") }),
    // A preview writes to Garrett, never to whoever filled in the test checkout.
    emailBuyer: (message) => send({ name: "Garrett Craig Photography", ...message, ...(!production && { to: env("PRINTS_EMAIL_TO") }) }),
  };
}
