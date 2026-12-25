// Where the lab picks up a photo to print: /api/prints/file/<token>.
// Each order gets its own unguessable token, good for 30 days. The answer is a
// redirect to a fresh full-size link, because Flickr's own links may expire.
import { originalUrl } from "../lib/print-orders.mjs";
import { world } from "../lib/print-world.mjs";

const gone = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

export default async (req, context) => {
  const { token } = context.params;
  if (!/^[0-9a-f]{48}$/.test(token)) return gone();
  const w = world(context);
  const file = await w.store.get(`file/${token}`, { type: "json" });
  if (!file || w.now - file.created > 30 * 86400) return gone();
  try {
    return new Response(null, {
      status: 302,
      headers: { Location: await originalUrl(file.photo, w), "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  } catch (error) {
    console.error("Print file:", error.message);
    return new Response("Try again shortly", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
};

export const config = { path: "/api/prints/file/:token", method: "GET" };
