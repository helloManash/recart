// POST /api/cart-drop: the shopper left checkout without ordering. Builds a CART_DROP event,
// stores it, and sends it to the voice queue (QUEUE_URL). Sends at most once per session.
import { randomUUID } from "node:crypto";
import { putJson, getJson, pushEvent, readBody, cleanSession, json, sameOrigin, dbConnected } from "./_lib/store.js";

const QUEUE_URL = process.env.QUEUE_URL || "https://voice-automation-workflow-1732046ca1be2525.v0.build/api/queue";
// Only these numbers are ever sent to the voice queue, so nobody can use the site to call strangers.
const ALLOWED = (process.env.ALLOWED_PHONES || "").split(",").map((s) => s.trim()).filter(Boolean);

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
  try {
    const body = await readBody(req);
    const sessionId = String(body.sessionId || "").slice(0, 80);
    if (!sessionId) return json(res, 400, { error: "sessionId is required" });
    const stored = await getJson(`session:${sessionId}`);
    if (stored?.status === "placed") return json(res, 200, { ok: true, skipped: "order already placed" });
    if (stored?.dropEventId) return json(res, 200, { ok: true, skipped: "already sent", eventId: stored.dropEventId });
    const s = stored || { ...cleanSession({ ...body.session, sessionId }), status: "active" };

    const event = {
      schemaVersion: "1.0",
      eventId: randomUUID(),
      eventType: "CART_DROP",
      occurredAt: new Date().toISOString(),
      sessionId,
      customer: { phoneNumber: s.customer.phoneNumber, locale: s.customer.locale },
      cart: { total: s.cart.total },
      ...(s.points ? { suggestedPaymentMethod: { type: "POINTS", pointsProgramName: s.points.programName, pointsAvailable: s.points.available, pointsValue: s.points.value } } : {}),
    };

    let delivery;
    if (!event.customer.phoneNumber) delivery = { sent: false, reason: "no phone number on the session" };
    else if (!ALLOWED.includes(event.customer.phoneNumber)) delivery = { sent: false, reason: "phone number not in ALLOWED_PHONES" };
    else {
      try {
        const r = await fetch(QUEUE_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(event), signal: AbortSignal.timeout(10000) });
        delivery = { sent: r.ok, status: r.status, response: (await r.text()).slice(0, 300) };
      } catch (error) {
        delivery = { sent: false, reason: String(error.message).slice(0, 200) };
      }
    }

    await putJson(`session:${sessionId}`, { ...s, status: "dropped", droppedAt: event.occurredAt, dropEventId: event.eventId, updatedAt: event.occurredAt });
    await pushEvent({ ...event, delivery });
    const masked = { ...event, customer: { ...event.customer, phoneNumber: event.customer.phoneNumber ? event.customer.phoneNumber.slice(0, 4) + "…" + event.customer.phoneNumber.slice(-2) : "" } };
    return json(res, 200, { ok: true, stored: dbConnected, event: masked, delivery });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}
