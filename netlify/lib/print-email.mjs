// The email a buyer gets when their print ships: a designed version, and the same words as plain text.
// Email apps ignore stylesheets and web fonts, so styles are inline and the colors repeat brand.css.
import { sizeName } from "../../assets/js/print-sizes.mjs";
import { findPhoto } from "./prints.mjs";

const SITE = "https://garrettgcraig.com";
const SANS = "'Hanken Grotesk',system-ui,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
const SERIF = "'Source Serif 4',Georgia,'Times New Roman',serif";
const NOTE = "New tracking links can take a day to show any movement. If anything is wrong with your print, just reply to this email.";
const THANKS = "Thank you for buying one of my photos!";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Checkout often fills in names as "JO".
function firstName(session) {
  const first = session.customer_details?.name?.trim().split(/\s+/)[0] ?? "";
  return first.length > 2 && first === first.toUpperCase() ? first[0] + first.slice(1).toLowerCase() : first;
}

// Shown plain, with no mat or frame, because the print arrives without one.
function picture(photo, link) {
  if (!photo?.display_url) return "";
  const width = Math.round(Math.min(540, 560 * (photo.width / photo.height)));
  return `<a href="${esc(link)}"><img src="${esc(photo.display_url)}" width="${width}" alt="The photo you chose" style="display:block;margin:0 auto;width:100%;max-width:${width}px;height:auto;border:0;box-shadow:0 2px 4px rgba(27,37,48,0.12),0 12px 32px rgba(27,37,48,0.2)"></a>`;
}

export function shippedEmail(session, packages, world) {
  const parcels = packages.map((p) => ({
    link: /^https:\/\//.test(p.trackingUrl ?? "") ? p.trackingUrl : "",
    number: [p.carrier, p.trackingNumber].filter(Boolean).join(" "),
  })).filter((p) => p.link || p.number);
  const first = firstName(session);
  const hello = `Hi${first ? ` ${first}` : ""},`;
  const photo = findPhoto(world.albums, session.metadata.photo_id);
  const size = sizeName({ inches: session.metadata.size.split("x") }, photo ?? { width: 0, height: 1 });
  const link = `${world.origin}/photography?photo=${session.metadata.photo_id}`;
  const p = (words, style = "") => `<p style="margin:0 0 18px;font:17px/1.6 ${SERIF};color:#1B2530;${style}">${words}</p>`;

  const tracking = parcels.map(({ link: url, number }, i) => {
    const label = parcels.length > 1 ? `Track package ${i + 1}` : "Track your package";
    return (url ? `<a href="${esc(url)}" style="display:inline-block;background:#2D5A7B;color:#F6F6F2;font:600 16px/1 ${SANS};padding:16px 30px;border-radius:999px;text-decoration:none">${label}</a>` : "")
      + (number ? `<p style="margin:12px 0 22px;font:14px/1.4 ${SANS};color:#56606A">${esc(number)}</p>` : `<p style="margin:0 0 22px"></p>`);
  }).join("");

  return {
    to: session.customer_details?.email,
    key: `shipped-${session.id}`,
    subject: "Your print has shipped",
    text: [
      hello,
      `Your ${size} print is on its way. This is the photo you chose:\n${link}`,
      parcels.length ? `Tracking:\n${parcels.map((x) => [x.number, x.link].filter(Boolean).join("\n")).join("\n\n")}` : "",
      NOTE,
      THANKS,
      `Garrett Craig\n${SITE}`,
    ].filter(Boolean).join("\n\n"),
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>Your print has shipped</title></head>`
      + `<body style="margin:0;padding:0;background:#F6F6F2"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F6F2"><tr><td align="center" style="padding:36px 20px 44px">`
      + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px"><tr><td align="center" style="text-align:center">`
      + `<p style="margin:0 0 30px;font:600 15px/1.3 ${SANS};color:#2D5A7B">Garrett Craig Photography</p>`
      + `<h1 style="margin:0 0 30px;font:700 30px/1.15 ${SANS};letter-spacing:-0.02em;color:#1B2530">Your print is on its way</h1>`
      + picture(photo, link)
      + `<p style="margin:20px 0 28px;font:14px/1.4 ${SANS};color:#56606A">${size} print</p>`
      + tracking
      + `</td></tr><tr><td style="border-top:1px solid #D8DAD3;padding-top:28px;text-align:left">`
      + p(esc(hello)) + p(THANKS) + p(NOTE) + p("Garrett", "margin-bottom:28px")
      + `<p style="margin:0;font:14px/1.5 ${SANS}"><a href="${SITE}/photography" style="color:#2D5A7B">See more of my photos</a></p>`
      + `</td></tr></table></td></tr></table></body></html>`,
  };
}
