// Print checkout: prices come from data/prints.json and photos from
// data/photos.json, never from the visitor's request.
import { needsBorder, sizeName, sizesFor } from "../../assets/js/print-sizes.mjs";

export const STRIPE_VERSION = "2026-12-16.endive";

export function findPhoto(albums, id) {
  for (const album of Object.values(albums)) {
    const photo = album.photos.find((p) => p.id === id);
    if (photo) return photo;
  }
  return null;
}

// A test key works everywhere except the live site, so nobody can place a
// pretend order there.
export function isOpen(key, production) {
  if (!key) return false;
  return !(production && /^[a-z]+_test_/.test(key));
}

export function sessionParams(photo, size, options, origin) {
  const name = `${sizeName(size, photo)} photo print`;
  const title = photo.title || `Photo ${photo.id}`;
  const border = needsBorder(photo) ? " Printed whole, with white borders." : "";
  const params = {
    mode: "payment",
    // Charge the dollar price shown on the site; Stripe would otherwise convert it for buyers abroad.
    "adaptive_pricing[enabled]": "false",
    success_url: `${origin}/photography?print=ordered`,
    cancel_url: `${origin}/photography?photo=${photo.id}`,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": options.currency,
    "line_items[0][price_data][unit_amount]": String(size.price_cents),
    "line_items[0][price_data][product_data][name]": name,
    "line_items[0][price_data][product_data][description]": `${title}. ${options.paper}.${border}`,
    "line_items[0][price_data][product_data][images][0]": photo.display_url,
    "shipping_options[0][shipping_rate_data][type]": "fixed_amount",
    "shipping_options[0][shipping_rate_data][display_name]": options.shipping_label,
    "shipping_options[0][shipping_rate_data][fixed_amount][amount]": String(options.shipping_cents),
    "shipping_options[0][shipping_rate_data][fixed_amount][currency]": options.currency,
    // What Garrett sees on the payment in Stripe: enough to order from the lab.
    "payment_intent_data[description]": `${name}: ${title}, ${photo.flickr_url}`,
  };
  options.countries.forEach((country, i) => {
    params[`shipping_address_collection[allowed_countries][${i}]`] = country;
  });
  for (const [key, value] of Object.entries({ photo_id: photo.id, size: size.id, flickr_url: photo.flickr_url })) {
    params[`metadata[${key}]`] = value;
    params[`payment_intent_data[metadata][${key}]`] = value;
  }
  if (options.collect_tax) {
    params["automatic_tax[enabled]"] = "true";
    params["line_items[0][price_data][tax_behavior]"] = "exclusive";
    params["shipping_options[0][shipping_rate_data][tax_behavior]"] = "exclusive";
  }
  return params;
}

export async function checkout(body, { key, production, origin, albums, options, fetch }) {
  if (!isOpen(key, production)) return { status: 503, json: { error: "Prints aren’t on sale right now." } };
  const photo = findPhoto(albums, String(body?.photo ?? ""));
  if (!photo) return { status: 404, json: { error: "That photo is no longer available." } };
  const size = sizesFor(photo, options).find((s) => s.id === body.size);
  if (!size) return { status: 400, json: { error: "That size isn’t available for this photo." } };

  const failed = { status: 502, json: { error: "Checkout didn’t open. Please try again in a minute." } };
  try {
    const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Stripe-Version": STRIPE_VERSION,
      },
      body: new URLSearchParams(sessionParams(photo, size, options, origin)).toString(),
    });
    const session = await res.json();
    if (!res.ok || !session.url) {
      console.error("Stripe refused the checkout:", res.status, session.error?.message);
      return failed;
    }
    return { status: 200, json: { url: session.url } };
  } catch (error) {
    console.error("Stripe could not be reached:", error);
    return failed;
  }
}
