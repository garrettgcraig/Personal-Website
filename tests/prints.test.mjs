import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { needsBorder, sizeName, sizesFor } from "../assets/js/print-sizes.mjs";
import { checkout, isOpen, sessionParams } from "../netlify/lib/prints.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const options = read("../data/prints.json");
const albums = read("../data/photos.json");
const photo = { id: "1", title: "", width: 1600, height: 1067, print_px: 5472, display_url: "https://x/1_h.jpg", flickr_url: "https://flickr/1" };
const world = (over = {}) => ({
  key: "rk_live_x", production: true, origin: "https://garrettgcraig.com", options,
  albums: { a: { photos: [photo] } },
  fetch: async () => ({ ok: true, status: 200, json: async () => ({ url: "https://checkout.stripe.com/c/1" }) }),
  ...over,
});
const ids = (p) => sizesFor(p, options).map((s) => s.id);

test("sizes follow the original's resolution", () => {
  assert.deepEqual(ids(photo), ["8x12", "12x18", "16x24", "20x30"]);
  assert.deepEqual(ids({ ...photo, print_px: 5399 }), ["8x12", "12x18", "16x24"]);
  assert.deepEqual(ids({ ...photo, print_px: 4799 }), ["8x12", "12x18"]);
  assert.deepEqual(ids({ ...photo, print_px: 4319 }), ["8x12"]);
  assert.deepEqual(ids({ ...photo, print_px: 2879 }), []);
  assert.deepEqual(ids({ ...photo, print_px: null }), []);
});

test("size names turn with the photo, and odd shapes get borders", () => {
  assert.equal(sizeName(options.sizes[0], photo), "12 × 8 in");
  assert.equal(sizeName(options.sizes[0], { width: 2, height: 3 }), "8 × 12 in");
  assert.equal(needsBorder(photo), false);
  assert.equal(needsBorder({ width: 1600, height: 552 }), true);
});

test("every gallery photo has a pixel size, and checkout refuses sizes it can't support", async () => {
  for (const p of Object.values(albums).flatMap((a) => a.photos)) {
    assert.ok(p.print_px, `no print_px for ${p.id}`);
    for (const size of options.sizes) {
      const enough = p.print_px >= size.min_ppi * Math.max(...size.inches);
      const out = await checkout({ photo: p.id, size: size.id }, world({ albums }));
      assert.equal(out.status, enough ? 200 : 400, `${p.id} at ${size.id}`);
    }
  }
});

test("price and photo come from the site, not the request", async () => {
  let sent;
  const fetch = async (url, init) => { sent = new URLSearchParams(init.body); return world().fetch(); };
  const out = await checkout({ photo: "1", size: "16x24", price_cents: 1 }, world({ fetch }));
  assert.equal(out.json.url, "https://checkout.stripe.com/c/1");
  assert.equal(sent.get("line_items[0][price_data][unit_amount]"), "11000");
  assert.equal(sent.get("payment_intent_data[metadata][photo_id]"), "1");
  assert.equal(sent.get("shipping_address_collection[allowed_countries][0]"), "US");
  assert.equal(sent.get("automatic_tax[enabled]"), null);
  assert.equal(sent.get("adaptive_pricing[enabled]"), "false");
});

test("tax is added on top once switched on", () => {
  const params = sessionParams(photo, options.sizes[0], { ...options, collect_tax: true }, "https://x");
  assert.equal(params["automatic_tax[enabled]"], "true");
  assert.equal(params["line_items[0][price_data][tax_behavior]"], "exclusive");
});

test("bad requests never reach Stripe", async () => {
  const fetch = async () => assert.fail("called Stripe");
  assert.equal((await checkout({ photo: "2", size: "8x12" }, world({ fetch }))).status, 404);
  assert.equal((await checkout({ photo: "1", size: "9x9" }, world({ fetch }))).status, 400);
  assert.equal((await checkout(null, world({ fetch }))).status, 404);
  assert.equal((await checkout({ photo: "1", size: "8x12" }, world({ fetch, key: undefined }))).status, 503);
});

test("test keys only work off the live site", () => {
  assert.equal(isOpen("rk_test_x", true), false);
  assert.equal(isOpen("sk_test_x", false), true);
  assert.equal(isOpen("rk_live_x", true), true);
});

test("a Stripe refusal becomes a plain message", async () => {
  const fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: "Invalid key" } }) });
  const out = await checkout({ photo: "1", size: "8x12" }, world({ fetch }));
  assert.equal(out.status, 502);
  assert.doesNotMatch(out.json.error, /key/);
});
