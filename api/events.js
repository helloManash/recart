// GET /api/events: the latest CART_DROP events, whether they reached the queue, the limits in force,
// and how many events each customer has used (phone numbers masked).
import { recentEvents, json, dbConnected, eventLimits, maskPhone, getNumber } from "./_lib/store.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return json(res, 405, { error: "GET only" });
  try {
    const raw = await recentEvents(50);
    const phones = [...new Set(raw.map((e) => e.customer?.phoneNumber).filter(Boolean))];
    const usage = {};
    for (const p of phones) usage[maskPhone(p)] = await getNumber(`limit:${p}`);
    const events = raw.map((e) => ({ ...e, customer: { ...e.customer, phoneNumber: maskPhone(e.customer?.phoneNumber) } }));
    return json(res, 200, { dbConnected, limits: eventLimits(), eventsSentPerCustomer: usage, queueUrl: process.env.QUEUE_URL ? new URL(process.env.QUEUE_URL).host + new URL(process.env.QUEUE_URL).pathname : null, events });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}
