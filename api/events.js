// GET /api/events: the latest CART_DROP events, whether they reached the queue, the limits in force,
// and how many events each customer has used (phone numbers masked).
import { withAuth } from "./_lib/auth.js";
import { recentEvents, json, dbConnected, eventLimits, maskPhone, getNumber } from "./_lib/store.js";

async function handler(req, res) {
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

// Only signed-in ReCart testers (see api/_lib/auth.js); the middleware checks too.
export default withAuth(handler);
