// Every 15 minutes, sends newly paid print orders to the lab.
// See netlify/lib/print-orders.mjs for the steps and netlify/lib/print-world.mjs
// for the settings. Netlify runs schedules on the live site only; on a deploy
// preview, use "Run now" on the function's page.
import { run } from "../lib/print-orders.mjs";
import { world } from "../lib/print-world.mjs";

export default async (req, context) => {
  console.log("Print orders:", JSON.stringify(await run(world(context))));
};

export const config = { schedule: "*/15 * * * *" };
