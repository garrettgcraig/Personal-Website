// Sends paid print orders to WHCC, the lab that prints them and mails them to
// the buyer. netlify/functions/print-orders.mjs runs this every 15 minutes.
//
// Each order moves through these states, kept in Netlify Blobs under the
// Stripe session's id so it can only be sent once:
//   (new) -> building -> submitting -> placed
// or "attention", where Garrett has been emailed and takes over by hand.
// Placed orders are then checked until they ship, and the buyer gets the
// tracking link: placed -> shipped.
import { createHmac, randomBytes } from "node:crypto";
import { needsBorder, sizesFor } from "../../assets/js/print-sizes.mjs";
import { STRIPE_VERSION, findPhoto, isOpen } from "./prints.mjs";

export const LAB = {
  live: "https://apis.whcc.com/api",
  test: "https://apis-stage.whcc.com/api",
};
const PRODUCT = "photo-print";
const LOOK_BACK = 45 * 86400; // seconds of paid orders to look through
const CHECK_EVERY = 0; // seconds between looks at an order that hasn't shipped
const LATE_AFTER = 14 * 86400; // tell Garrett if an order still hasn't shipped
const MAX_TRIES = 8; // about two hours
// Netlify stops a scheduled run at 30 seconds, and WHCC can take a few seconds
// to answer. No request starts after STOP_AFTER; the next run carries on.
const STOP_AFTER = 18000;
const ANSWER_WITHIN = 9000;

// The order can't go through as it stands, so trying again won't help.
export class NeedsGarrett extends Error {}

// ------------------------------------------------------------------ Stripe
export async function paidOrders({ stripeKey, production, fetch }, since) {
  const orders = [];
  let after = "";
  do {
    const query = new URLSearchParams({ status: "complete", limit: "100", "created[gte]": String(since) });
    if (after) query.set("starting_after", after);
    const r = await fetch(`https://api.stripe.com/v1/checkout/sessions?${query}`, {
      headers: { Authorization: `Bearer ${stripeKey}`, "Stripe-Version": STRIPE_VERSION },
    });
    const page = await r.json();
    if (!r.ok) throw new Error(`Stripe ${r.status}: ${page.error?.message}`);
    orders.push(...page.data);
    after = page.has_more ? page.data.at(-1).id : "";
  } while (after);
  return orders
    .filter((s) => s.payment_status === "paid" && s.metadata?.photo_id && s.livemode === production)
    .reverse(); // oldest first
}

// ------------------------------------------------------------------ Flickr
const quote = (v) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function flickrSignature(url, params, secret, tokenSecret) {
  const pairs = Object.entries(params).map(([k, v]) => [quote(k), quote(v)]).sort(([a], [b]) => (a < b ? -1 : 1));
  const base = ["GET", quote(url), quote(pairs.map((p) => p.join("=")).join("&"))].join("&");
  return createHmac("sha1", `${quote(secret)}&${quote(tokenSecret)}`).update(base).digest("base64");
}

// A fresh link to the full-size file. Flickr signs these links and they may expire.
export async function originalUrl(photoId, { flickr, fetch }) {
  const url = "https://api.flickr.com/services/rest/";
  const params = {
    method: "flickr.photos.getSizes", photo_id: photoId, format: "json", nojsoncallback: "1",
    oauth_consumer_key: flickr.key, oauth_token: flickr.token, oauth_nonce: randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1", oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_version: "1.0",
  };
  params.oauth_signature = flickrSignature(url, params, flickr.secret, flickr.tokenSecret);
  const r = await fetch(`${url}?${new URLSearchParams(params)}`);
  const data = await r.json();
  if (data.stat !== "ok") throw new Error(`Flickr: ${data.message ?? r.status}`);
  const original = data.sizes.size.find((s) => s.label === "Original");
  if (!original) throw new Error("Flickr did not offer the original size");
  return original.source;
}

// ------------------------------------------------------------------ WHCC
async function lab(world, method, path, body, headers = {}) {
  if (Date.now() > world.stopAt) throw new Error("Out of time, the next run carries on");
  const r = await world.fetch(LAB[world.production ? "live" : "test"] + path, {
    method,
    signal: AbortSignal.timeout(ANSWER_WITHIN),
    headers: {
      Authorization: `Bearer ${world.labKey}`,
      "WHCC-API-Version": "2026-10",
      ...(body && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  const detail = [data.code, data.detail ?? data.title ?? data.message, data.invalidParams && JSON.stringify(data.invalidParams)];
  const message = `WHCC ${r.status} on ${path}: ${detail.filter(Boolean).join(" ")}`;
  // These answers won't change by asking again.
  throw [400, 409, 413, 415, 422].includes(r.status) ? new NeedsGarrett(message) : new Error(message);
}

// The lab's own defaults, plus our size and luster paper.
export function selectionsFor(product, size) {
  const fields = product.configuration?.fields ?? [];
  const usable = (f) => (f.values ?? []).filter((v) => v.enabled !== false);
  const sizeField = fields.find((f) => f.field === "size");
  if (!sizeField || !usable(sizeField).some((v) => v.id === size.id)) throw new NeedsGarrett(`WHCC doesn't list ${size.id} prints`);
  const paper = fields.find((f) => usable(f).some((v) => /lust(re|er)/i.test(v.id)));
  if (!paper) throw new NeedsGarrett("WHCC doesn't list luster paper");
  const out = { quantity: 1 };
  for (const f of fields) {
    // WHCC works out the orientation from the photo.
    if (f.field === "quantity" || f.field === "orientation") continue;
    if (f === sizeField) out[f.field] = size.id;
    else if (f === paper) out[f.field] = usable(f).find((v) => /lust(re|er)/i.test(v.id)).id;
    else {
      const value = f.default ?? (f.required ? usable(f)[0]?.id : undefined);
      if (value !== undefined) out[f.field] = value;
    }
  }
  return out;
}

export function submissionFor(session, configuredProductId) {
  const to = session.collected_information?.shipping_details;
  if (!to?.address) throw new NeedsGarrett("Stripe has no shipping address for this order");
  const a = to.address;
  return {
    items: [{ configuredProductId, quantity: 1 }],
    reference: session.id.slice(-20), // on WHCC's paperwork, 32 characters at most
    shipping: {
      type: "dropship", // no priority: WHCC picks its cheapest method
      address: {
        name: to.name, addr1: a.line1, ...(a.line2 && { addr2: a.line2 }),
        city: a.city, state: a.state, zip: a.postal_code, country: a.country,
      },
    },
  };
}

// ------------------------------------------------------------------ one order
async function advance(session, order, world) {
  const { store, albums, options } = world;
  const save = async (changes) => {
    Object.assign(order, changes);
    await store.setJSON(`order/${session.id}`, order);
  };

  if (!order.state) {
    const photo = findPhoto(albums, session.metadata.photo_id);
    if (!photo) throw new NeedsGarrett("The photo is no longer in the gallery");
    const size = options.sizes.find((s) => s.id === session.metadata.size);
    if (!size || !sizesFor(photo, options).includes(size)) throw new NeedsGarrett("That size isn't sold for this photo any more");
    // WHCC crops to fit the paper, and these are promised whole with white borders.
    if (needsBorder(photo)) throw new NeedsGarrett("This photo needs white borders, which the automatic order can't add");

    const product = await lab(world, "GET", `/v1/catalog/products/${PRODUCT}`);
    const token = randomBytes(24).toString("hex");
    await store.setJSON(`file/${token}`, { photo: photo.id, created: world.now });
    const selections = selectionsFor(product.product ?? product, size);
    console.log(`Print order ${session.id}: ordering ${JSON.stringify(selections)}`);
    const built = await lab(world, "POST", "/v1/commerce/configured-products", {
      configuredProducts: [{
        productId: PRODUCT,
        selections,
        images: [{ url: `${world.origin}/api/prints/file/${token}` }],
      }],
    });
    await save({ state: "building", item: built.items[0].configuredProductId });
  }

  if (order.state === "building") {
    let item;
    for (let i = 0; i < 6; i++) {
      const list = await lab(world, "GET", `/v1/commerce/configured-products?ids=${encodeURIComponent(order.item)}`);
      item = list.items.find((x) => x.configuredProductId === order.item);
      if (item?.status !== "processing") break;
      await world.wait(2000);
    }
    if (item?.status === "processing") throw new Error("WHCC is still preparing the photo");
    if (item?.status !== "ready") throw new NeedsGarrett(`WHCC couldn't prepare the photo: ${JSON.stringify(item?.validationSummary ?? item?.status ?? null)}`);

    const body = submissionFor(session, order.item);
    const quote = await lab(world, "POST", "/v1/commerce/submissions/calculate", body);
    if (!quote.validation?.isValidForSubmit) throw new NeedsGarrett(`WHCC won't accept the order: ${JSON.stringify(quote.validation ?? null)}`);
    const cost = Math.round(Number(quote.totalPrice?.value) * 100);
    if (!Number.isFinite(cost)) throw new NeedsGarrett("WHCC gave no price");
    if (cost > session.amount_total) throw new NeedsGarrett(`WHCC would charge $${(cost / 100).toFixed(2)}, more than the buyer paid`);
    await save({ state: "submitting", cost, body });
  }

  if (order.state === "submitting") {
    // The same key and body never place a second order, so retrying is safe.
    const id = order.submission
      ?? (await lab(world, "POST", "/v1/commerce/submissions", order.body, { "Idempotency-Key": session.id.slice(-36) })).id;
    if (!order.submission) await save({ submission: id });
    let sub;
    for (let i = 0; i < 4; i++) {
      sub = await lab(world, "GET", `/v1/commerce/submissions/${encodeURIComponent(id)}`);
      if (!["staged", "submitting"].includes(sub.status)) break;
      await world.wait(2000);
    }
    if (["placed", "shipped"].includes(sub.status)) {
      // The buyer's address isn't needed here once the lab has it.
      await save({ state: "placed", placed: world.now, body: undefined });
      console.log(`Print order ${session.id}: ${sub.status}, WHCC submission ${id}, lab cost $${(order.cost / 100).toFixed(2)}`);
    } else if (["staged", "submitting"].includes(sub.status)) {
      throw new Error(`WHCC is still placing the order (${sub.status})`);
    } else {
      const codes = (sub.orders ?? []).map((o) => o.failure?.code).filter(Boolean).join(", ");
      throw new NeedsGarrett(`WHCC reports the order as ${sub.status}${codes ? ` (${codes})` : ""}`);
    }
  }
}

// ------------------------------------------------------------------ shipping
// Every package WHCC has sent for a submission, or [] while it's in production.
async function shipments(submission, world) {
  const sub = await lab(world, "GET", `/v1/commerce/submissions/${encodeURIComponent(submission)}`);
  const packages = [], progress = [];
  console.log("Entries:", JSON.stringify((sub.orders ?? []).map((o) => ({ keys: Object.keys(o), status: o.status, number: o.orderNumber }))));
  for (const { confirmationId } of sub.orders ?? []) {
    if (!confirmationId) continue;
    const list = await lab(world, "GET", `/v1/fulfillment/orders?entryConfirmationId=${encodeURIComponent(confirmationId)}`);
    const given = sub.orders.find((o) => o.confirmationId === confirmationId);
    const other = await lab(world, "GET", `/v1/fulfillment/orders?sourceConfirmationId=${encodeURIComponent(confirmationId)}`);
    const all = await lab(world, "GET", "/v1/fulfillment/orders?limit=3");
    console.log("Shape:", JSON.stringify({ entry: Object.keys(given), status: given.status, number: given.orderNumber, path: given.actions?.fulfillment?.url?.replace(/=.*/, "="),
      byEntry: Object.keys(list), byEntryCount: list.items?.length, bySource: other.items?.length, all: all.items?.length, item: Object.keys(all.items?.[0] ?? {}) }));
    for (const { id } of list.items ?? []) {
      const order = await lab(world, "GET", `/v1/fulfillment/orders/${encodeURIComponent(id)}`);
      packages.push(...(order.shipments ?? []));
      progress.push(order.progress?.fulfillment);
    }
  }
  console.log(`WHCC submission ${submission}: ${sub.status}, orders ${JSON.stringify(progress)}, packages ${packages.length}`);
  return packages;
}

export function shippedEmail(session, packages, world) {
  const tracking = packages.map((p) => {
    const link = /^https:\/\//.test(p.trackingUrl ?? "") ? p.trackingUrl : "";
    const number = [p.carrier, p.trackingNumber].filter(Boolean).join(" ");
    return [number, link].filter(Boolean).join("\n");
  }).filter(Boolean);
  const first = session.customer_details?.name?.trim().split(/\s+/)[0];
  return {
    to: session.customer_details?.email,
    key: `shipped-${session.id}`,
    subject: "Your print has shipped",
    text: [
      `Hi${first ? ` ${first}` : ""},`,
      `Your ${session.metadata.size.replace("x", " × ")} in print is on its way. This is the photo you chose:\n${world.origin}/photography?photo=${session.metadata.photo_id}`,
      tracking.length ? `Tracking:\n${tracking.join("\n\n")}` : "",
      "New tracking links can take a day to show any movement. If anything is wrong with your print, just reply to this email.",
      "Thank you for buying one of my photos!",
      "Garrett Craig\nhttps://garrettgcraig.com",
    ].filter(Boolean).join("\n\n"),
  };
}

const lateEmail = (session, order) => ({
  subject: `A print hasn't shipped yet: ${session.metadata.size}`,
  text: [
    "WHCC took this order two weeks ago, and the site hasn't seen it ship. Please check it in your WHCC account.",
    `Size: ${session.metadata.size} in\nPhoto: ${session.metadata.flickr_url}\nWHCC submission: ${order.submission}`,
    "The site keeps checking, and the buyer still gets a tracking email if it ships.",
  ].join("\n\n"),
});

async function checkShipping(session, order, world) {
  const save = (changes) => world.store.setJSON(`order/${session.id}`, Object.assign(order, changes));
  await save({ checked: world.now });
  const packages = await shipments(order.submission, world);
  if (packages.length) {
    await world.emailBuyer(shippedEmail(session, packages, world));
    await save({ state: "shipped", shipped: world.now });
    return true;
  }
  if (!order.late && world.now - order.placed > LATE_AFTER) {
    await world.email(lateEmail(session, order));
    await save({ late: true });
  }
  return false;
}

function problemEmail(session, order, reason, world) {
  const photo = findPhoto(world.albums, session.metadata.photo_id);
  const size = session.metadata.size;
  const sent = order.body
    ? "It may have reached WHCC already. Check your WHCC orders before placing it by hand, so it isn't printed twice."
    : "It was not sent to WHCC, so it needs to be ordered by hand.";
  return {
    subject: `A print order needs you: ${size}`,
    text: [
      "Someone paid for a print, and the automatic lab order didn't go through.",
      "",
      `Size: ${size} in`,
      `Photo: ${session.metadata.flickr_url ?? photo?.flickr_url ?? session.metadata.photo_id}`,
      `Problem: ${reason}`,
      order.submission ? `WHCC submission: ${order.submission}` : "",
      "",
      sent,
      "The buyer's name and address are on the payment in Stripe:",
      `https://dashboard.stripe.com/${world.production ? "" : "test/"}payments/${session.payment_intent}`,
    ].join("\n"),
  };
}

// ------------------------------------------------------------------ one run
export async function run(world) {
  const { store } = world;
  if (!isOpen(world.stripeKey, world.production)) return { skipped: "prints are not on sale" };
  const missing = ["labKey", "emailTo"].filter((k) => !world[k])
    .concat(["key", "secret", "token", "tokenSecret"].filter((k) => !world.flickr[k]).map((k) => `flickr.${k}`));
  if (missing.length) return { skipped: `not set up: ${missing.join(", ")}` };

  // Orders from before the automation was switched on were placed by hand.
  let start = await store.get("start", { type: "json" });
  if (!start) {
    start = { at: world.now };
    await store.setJSON("start", start);
  }

  const counts = { placed: 0, waiting: 0, attention: 0, shipped: 0 };
  world = { ...world, stopAt: Date.now() + STOP_AFTER };
  const unshipped = [];
  for (const session of await paidOrders(world, Math.max(start.at, world.now - LOOK_BACK))) {
    if (Date.now() > world.stopAt) break;
    const order = (await store.get(`order/${session.id}`, { type: "json" })) ?? {};
    if (order.state === "placed" && world.now - (order.checked ?? 0) >= CHECK_EVERY) unshipped.push([session, order]);
    if (["placed", "shipped", "attention"].includes(order.state)) continue;
    try {
      await advance(session, order, world);
      counts.placed += 1;
    } catch (error) {
      const tries = (order.tries ?? 0) + 1;
      console.error(`Print order ${session.id}, try ${tries}:`, error.message);
      if (error instanceof NeedsGarrett || tries >= MAX_TRIES) {
        // Email first: if that fails, the order stays open and is retried.
        try {
          await world.email(problemEmail(session, order, error.message, world));
        } catch (failed) {
          console.error("Could not email about it:", failed.message);
          counts.waiting += 1;
          continue;
        }
        await store.setJSON(`order/${session.id}`, { state: "attention", reason: error.message, submission: order.submission });
        counts.attention += 1;
      } else {
        await store.setJSON(`order/${session.id}`, { ...order, tries });
        counts.waiting += 1;
      }
    }
  }

  // New orders come first; whoever was checked longest ago is next.
  unshipped.sort(([, a], [, b]) => (a.checked ?? 0) - (b.checked ?? 0));
  for (const [session, order] of unshipped) {
    if (Date.now() > world.stopAt) break;
    try {
      if (await checkShipping(session, order, world)) counts.shipped += 1;
    } catch (error) {
      console.error(`Print order ${session.id}, shipping check:`, error.message);
    }
  }
  return counts;
}
