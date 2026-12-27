import test from "node:test";
import assert from "node:assert/strict";
import { flickrSignature, originalUrl, run, selectionsFor } from "../netlify/lib/print-orders.mjs";
import { shippedEmail } from "../netlify/lib/print-email.mjs";
import { readFileSync } from "node:fs";

const options = JSON.parse(readFileSync(new URL("../data/prints.json", import.meta.url)));
const photo = { id: "1", width: 1600, height: 1067, print_px: 5472, flickr_url: "https://flickr/1" };
const wide = { ...photo, id: "2", height: 552 };
const session = (over = {}) => ({
  id: "cs_live_" + "a".repeat(40), livemode: true, payment_status: "paid", amount_total: 12200, payment_intent: "pi_1",
  metadata: { photo_id: "1", size: "16x24", flickr_url: "https://flickr/1" },
  customer_details: { name: "Jo Buyer", email: "jo@example.com" },
  collected_information: { shipping_details: { name: "Jo Buyer", address: { line1: "1 Main St", line2: null, city: "Goleta", state: "CA", postal_code: "93117", country: "US" } } },
  ...over,
});
const product = { configuration: { fields: [
  { field: "size", required: true, values: options.sizes.map((s) => ({ id: s.id, enabled: true })), default: "8x12" },
  { field: "photo_print", required: true, values: [{ id: "fuji_deep_matte_photo_print", enabled: true }, { id: "lustre_photo_print", enabled: true }], default: "fuji_deep_matte_photo_print" },
  { field: "mounting", required: true, values: [{ id: "none", enabled: true }], default: "none" },
  { field: "orientation", required: false, values: [{ id: "portrait", enabled: true }] },
] } };

// A pretend Stripe and WHCC. `lab` overrides single answers.
function setup({ sessions = [session()], lab = {}, ...over } = {}) {
  const saved = new Map([["start", { at: 1 }]]);
  const calls = [], emails = [], buyerEmails = [];
  const answers = {
    "GET product": () => product,
    "POST configured": () => ({ items: [{ configuredProductId: "cp1", status: "processing" }] }),
    "GET configured": () => ({ items: [{ configuredProductId: "cp1", status: "ready" }] }),
    "POST calculate": () => ({ validation: { isValidForSubmit: true }, totalPrice: { value: "40.70", code: "USD" } }),
    "POST submit": () => ({ id: "sub1", status: "submitting" }),
    "GET submission": () => ({ id: "sub1", status: "placed", orders: [{ confirmationId: "conf1" }] }),
    "GET lab orders": () => ({ items: [{ id: "o1" }] }),
    "GET lab order": () => ({ id: "o1", shipments: [] }),
    ...lab,
  };
  const name = (method, url) => url.includes("/catalog/") ? "GET product"
    : url.includes("/fulfillment/orders?") ? "GET lab orders" : url.includes("/fulfillment/orders/") ? "GET lab order"
    : url.includes("configured-products") ? `${method} configured`
      : url.endsWith("/calculate") ? "POST calculate"
        : method === "POST" ? "POST submit" : "GET submission";
  const world = {
    production: true, stripeKey: "rk_live_x", labKey: "k", emailTo: "me@example.com", origin: "https://site",
    flickr: { key: "k", secret: "s", token: "t", tokenSecret: "ts" },
    albums: { a: { photos: [photo, wide] } }, options, now: 2_000_000, wait: async () => {},
    store: {
      get: async (k) => structuredClone(saved.get(k) ?? null),
      setJSON: async (k, v) => { saved.set(k, structuredClone(v)); },
    },
    email: async (m) => { emails.push(m); },
    emailBuyer: async (m) => { buyerEmails.push(m); },
    fetch: async (url, init = {}) => {
      if (url.startsWith("https://api.stripe.com")) return { ok: true, json: async () => ({ data: sessions, has_more: false }) };
      const step = name(init.method, url);
      calls.push({ step, url, headers: init.headers, body: init.body && JSON.parse(init.body) });
      const out = answers[step]();
      return out.http ? { ok: false, status: out.http, json: async () => out } : { ok: true, status: 200, json: async () => out };
    },
    ...over,
  };
  return { world, saved, calls, emails, buyerEmails, steps: () => calls.map((c) => c.step), order: () => saved.get(`order/${sessions[0].id}`) };
}

test("a paid order goes to the live lab once, with the buyer's address", async () => {
  const t = setup();
  assert.deepEqual(await run(t.world), { placed: 1, waiting: 0, attention: 0, shipped: 0 });
  const built = t.calls.find((c) => c.step === "POST configured").body.configuredProducts[0];
  assert.deepEqual(built.selections, { quantity: 1, size: "16x24", photo_print: "lustre_photo_print", mounting: "none" });
  assert.match(built.images[0].url, /^https:\/\/site\/api\/prints\/file\/[0-9a-f]{48}$/);
  const sent = t.calls.find((c) => c.step === "POST submit");
  assert.ok(sent.url.startsWith("https://apis.whcc.com/api/"));
  assert.ok(sent.headers["Idempotency-Key"]);
  assert.deepEqual(sent.body.shipping.address, { name: "Jo Buyer", addr1: "1 Main St", city: "Goleta", state: "CA", zip: "93117", country: "US" });
  assert.ok(sent.body.reference.length <= 32);
  assert.equal(t.order().body, undefined);
  await run(t.world);
  assert.equal(t.steps().filter((s) => s.startsWith("POST")).length, 3);
  assert.equal(t.emails.length, 0);
});

test("previews use the lab's test system and ignore live payments", async () => {
  const t = setup({ production: false, stripeKey: "sk_test_x" });
  await run(t.world);
  assert.equal(t.calls.length, 0);
  const u = setup({ sessions: [session({ livemode: false })], production: false, stripeKey: "sk_test_x" });
  await run(u.world);
  assert.ok(u.calls.length && u.calls.every((c) => c.url.startsWith("https://apis-stage.whcc.com/api/")));
});

test("a lost answer is retried with the same key and body", async () => {
  let n = 0;
  const t = setup({ lab: { "POST submit": () => (n++ ? { id: "sub1" } : { http: 503 }) } });
  assert.equal((await run(t.world)).waiting, 1);
  assert.equal((await run(t.world)).placed, 1);
  const [a, b] = t.calls.filter((c) => c.step === "POST submit");
  assert.equal(a.headers["Idempotency-Key"], b.headers["Idempotency-Key"]);
  assert.deepEqual(a.body, b.body);
  assert.equal(t.calls.filter((c) => c.step === "POST configured").length, 1);
});

test("orders the lab can't take are emailed once, never submitted", async () => {
  const cases = [
    { sessions: [session({ metadata: { photo_id: "2", size: "8x12" } })] },
    { sessions: [session({ metadata: { photo_id: "9", size: "8x12" } })] },
    { sessions: [session({ collected_information: null })] },
    { lab: { "POST calculate": () => ({ validation: { isValidForSubmit: true }, totalPrice: { value: "500.00" } }) } },
    { lab: { "POST calculate": () => ({ validation: { isValidForSubmit: false } }) } },
    { lab: { "GET configured": () => ({ items: [{ configuredProductId: "cp1", status: "failed" }] }) } },
  ];
  for (const c of cases) {
    const t = setup(c);
    assert.equal((await run(t.world)).attention, 1);
    await run(t.world);
    assert.equal(t.emails.length, 1);
    assert.match(t.emails[0].text, /was not sent to WHCC/);
    assert.ok(!t.steps().includes("POST submit"));
  }
});

test("a slow lab stops the run in time, and the next run carries on", async (c) => {
  c.mock.timers.enable({ apis: ["Date"], now: 0 });
  const slow = (answer) => () => { c.mock.timers.tick(5000); return answer; };
  const t = setup({ lab: {
    "GET product": slow(product),
    "POST configured": slow({ items: [{ configuredProductId: "cp1", status: "processing" }] }),
    "GET configured": slow({ items: [{ configuredProductId: "cp1", status: "ready" }] }),
    "POST calculate": slow({ validation: { isValidForSubmit: true }, totalPrice: { value: "40.70" } }),
  } });
  assert.equal((await run(t.world)).waiting, 1);
  assert.ok(Date.now() <= 20000);
  assert.equal((await run(t.world)).placed, 1);
  assert.equal(t.calls.filter((x) => x.step === "POST configured").length, 1);
  assert.equal(t.calls.filter((x) => x.step === "POST submit").length, 1);
});

test("a rejected or unanswered submission warns against printing twice", async () => {
  const t = setup({ lab: { "GET submission": () => ({ status: "failed", orders: [{ failure: { code: "rejected_by_whcc" } }] }) } });
  await run(t.world);
  assert.match(t.emails[0].text, /rejected_by_whcc/);
  assert.match(t.emails[0].text, /printed twice/);
  const u = setup({ lab: { "POST submit": () => ({ http: 500 }) } });
  for (let i = 0; i < 10; i++) await run(u.world);
  assert.equal(u.emails.length, 1);
  assert.equal(u.calls.filter((c) => c.step === "POST submit").length, 8);
});

test("a failed email keeps the order open", async () => {
  const bad = session({ id: "cs_live_bad", metadata: { photo_id: "9", size: "8x12" } });
  const t = setup({ sessions: [session(), bad], email: async () => { throw new Error("down"); } });
  assert.deepEqual(await run(t.world), { placed: 1, waiting: 1, attention: 0, shipped: 0 }); // and doesn't hold up the others
  assert.equal(t.saved.get("order/cs_live_bad"), undefined);
});

test("nothing runs until everything is set, and older orders are left alone", async () => {
  const t = setup({ labKey: "" });
  assert.match((await run(t.world)).skipped, /labKey/);
  const u = setup();
  u.saved.delete("start");
  let asked;
  const fetch = u.world.fetch;
  u.world.fetch = (url, init) => { if (url.includes("stripe")) asked = new URL(url).searchParams.get("created[gte]"); return fetch(url, init); };
  await run(u.world);
  assert.equal(asked, "2000000");
});

test("the buyer gets one tracking email when the print ships", async () => {
  let packages = [], down = false;
  const t = setup({ lab: { "GET lab order": () => ({ shipments: packages }) } });
  const later = (seconds) => run({ ...t.world, now: t.world.now += seconds });
  t.world.emailBuyer = async (m) => { if (down) throw new Error("down"); t.buyerEmails.push(m); };
  await run(t.world);
  await later(3600);
  assert.equal(t.buyerEmails.length, 0);

  packages = [{ carrier: "UPS", trackingNumber: "1Z9", trackingUrl: "https://ups.example/1Z9" }];
  const before = t.calls.length;
  await later(900); // checked once an hour
  assert.equal(t.calls.length, before);
  down = true;
  assert.equal((await later(3600)).shipped, 0);
  down = false;
  assert.equal((await later(3600)).shipped, 1); // a failed email is tried again
  await later(3600);
  assert.equal(t.buyerEmails.length, 1);
  const [mail] = t.buyerEmails;
  assert.equal(mail.to, "jo@example.com");
  assert.match(mail.text, /^Hi Jo,\n[^]*24 × 16 in[^]*photo=1[^]*UPS 1Z9\nhttps:\/\/ups\.example\/1Z9/);
  assert.match(mail.html, /href="https:\/\/ups\.example\/1Z9"[^>]*>Track your package</);
  assert.match(mail.html, /24 × 16 in/);
  assert.equal(t.emails.length, 0);
});

test("the shipping email shows the photo and escapes what people typed", () => {
  const albums = { a: { photos: [{ ...photo, display_url: "https://img/1.jpg" }] } };
  const packages = [{ carrier: "UPS", trackingNumber: "1", trackingUrl: "https://ups/1" }, { carrier: "<b>", trackingUrl: "javascript:x" }];
  const mail = shippedEmail(session({ customer_details: { name: "<i>Jo", email: "jo@example.com" } }), packages, { albums, origin: "https://site" });
  assert.match(mail.html, /<img src="https:\/\/img\/1\.jpg"/);
  assert.match(mail.html, /Track package 1</);
  assert.match(mail.html, /Hi &lt;i&gt;Jo,/);
  assert.doesNotMatch(mail.html, /<b>|<i>|javascript:/);
  // A photo that has since left the gallery is just left out.
  assert.doesNotMatch(shippedEmail(session(), packages, { albums: {}, origin: "https://site" }).html, /<img/);
});

test("Garrett hears once about an order that hasn't shipped in two weeks", async () => {
  const t = setup();
  await run(t.world);
  for (const day of [13, 15, 16]) await run({ ...t.world, now: t.world.now + day * 86400 });
  assert.equal(t.emails.length, 1);
  assert.match(t.emails[0].text, /sub1/);
  assert.equal(t.order().state, "placed");
});

test("every size on sale must exist at the lab", () => {
  assert.throws(() => selectionsFor(product, { id: "9x9" }), /9x9/);
});

test("Flickr requests are signed as in the OAuth 1.0 example", async () => {
  assert.equal(flickrSignature("http://photos.example.net/photos", {
    file: "vacation.jpg", size: "original", oauth_consumer_key: "dpf43f3p2l4k3l03", oauth_token: "nnch734d00sl2jdk",
    oauth_signature_method: "HMAC-SHA1", oauth_timestamp: "1191242096", oauth_nonce: "kllo9940pd9333jh", oauth_version: "1.0",
  }, "kd94hf93k423kf44", "pfkkdhi9sl3r4s00"), "tR3+Ty81lMeYAr/Fid0kMTYa/WM=");
  const fetch = async () => ({ json: async () => ({ stat: "ok", sizes: { size: [{ label: "Large", source: "l" }, { label: "Original", source: "o" }] } }) });
  assert.equal(await originalUrl("1", { flickr: { key: "k", secret: "s", token: "t", tokenSecret: "u" }, fetch }), "o");
});
