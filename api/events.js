// GET /api/events: the latest CART_DROP events and whether they reached the queue (phone numbers masked).
import { recentEvents, json, dbConnected } from "./_lib/store.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return json(res, 405, { error: "GET only" });
  try {
    const events = (await recentEvents(50)).map((e) => ({ ...e, customer: { ...e.customer, phoneNumber: e.customer?.phoneNumber ? e.customer.phoneNumber.slice(0, 4) + "…" + e.customer.phoneNumber.slice(-2) : "" } }));
    return json(res, 200, { dbConnected, events });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}
