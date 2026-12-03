// A stand-in for the voice queue, for testing. POST stores what it receives (last 20, 1 day);
// GET shows them. Point QUEUE_URL at https://<site>/api/test-queue to see exactly what ReCart sends.
import { withAuth } from "./_lib/auth.js";
import { pushList, readList, readBody, json, dbConnected, maskPhone } from "./_lib/store.js";

async function handler(req, res) {
  try {
    if (req.method === "POST") {
      const body = await readBody(req);
      if (body?.eventType !== "CART_DROP") return json(res, 400, { error: "expected a CART_DROP event" });
      const text = JSON.stringify(body);
      if (text.length > 4000) return json(res, 413, { error: "too large" });
      await pushList("testqueue", { receivedAt: new Date().toISOString(), event: body }, 20, 86400);
      return json(res, 200, { ok: true, queued: true, eventId: body.eventId });
    }
    if (req.method === "GET") {
      const items = (await readList("testqueue", 20)).map((x) => ({ ...x, event: { ...x.event, customer: { ...x.event.customer, phoneNumber: maskPhone(x.event.customer?.phoneNumber) } } }));
      return json(res, 200, { dbConnected, received: items.length, items });
    }
    return json(res, 405, { error: "GET or POST" });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}

// Only signed-in ReCart testers (see api/_lib/auth.js); the middleware checks too.
export default withAuth(handler);
