// POST /api/cart-drop: the shopper left checkout without ordering. Builds a CART_DROP event,
// stores it, and sends it to the voice queue (QUEUE_URL). Sends at most once per session.
import { randomUUID } from "node:crypto";
import { chooseBestPoints } from "./_lib/choose.js";
import { customerMessage } from "./_lib/message.js";
import { currentConsent } from "./consent.js";
import { putJson, getJson, pushEvent, readBody, cleanSession, json, sameOrigin, dbConnected, incr, decr, getNumber, eventLimits, maskPhone } from "./_lib/store.js";

// Queue auth: QUEUE_API_KEY is sent as "Authorization: Bearer <key>", or as the raw key in the header named
// by QUEUE_AUTH_HEADER (e.g. x-api-key). Set both in Vercel; never in code.
function queueHeaders() {
  const key = process.env.QUEUE_API_KEY;
  const header = (process.env.QUEUE_AUTH_HEADER || "authorization").toLowerCase();
  if (!key) return {};
  return { [header]: header === "authorization" && !/^\w+ /.test(key) ? `Bearer ${key}` : key };
}
const QUEUE_URL = process.env.QUEUE_URL || "https://voice-automation-workflow-1732046ca1be2525.v0.build/api/queue";
// Only these numbers are ever sent to the voice queue, so nobody can use the site to call strangers.
const ALLOWED = (process.env.ALLOWED_PHONES || "").split(",").map((s) => s.trim()).filter(Boolean);

// suggestedPaymentMethod: the points program with the biggest discount, why, and the other options.
// Falls back to the single program the page sent if it didn't send the full list.
function suggestion(s) {
  const pick = s.pointsAccounts?.length ? chooseBestPoints(s.pointsAccounts, s.cart.total.amount) : null;
  if (pick) {
    const { pointsProgramName, pointsAvailable, pointsValue, pointsToUse, expiresAt } = pick.best;
    return {
      suggestedPaymentMethod: { type: "POINTS", pointsProgramName, pointsAvailable, pointsValue, pointsToUse, ...(expiresAt ? { expiresAt } : {}), remainingToPay: pick.remainingToPay, selectionReason: pick.reason },
      alternativePaymentMethods: pick.alternatives.map((a) => ({ type: "POINTS", ...a })),
    };
  }
  return s.points ? { suggestedPaymentMethod: { type: "POINTS", pointsProgramName: s.points.programName, pointsAvailable: s.points.available, pointsValue: s.points.value } } : {};
}

// The customer is the phone number we would call. Takes one of their MAX_EVENTS_PER_CUSTOMER slots;
// false when they have none left. Without a database there is nothing to count against, so it allows.
async function reserveSlot(phone) {
  const { maxEventsPerCustomer, windowHours } = eventLimits();
  if (!dbConnected) return true;
  const n = await incr(`limit:${phone}`, Math.round(windowHours * 3600));
  if (n > maxEventsPerCustomer) {
    await decr(`limit:${phone}`);
    return false;
  }
  return true;
}
async function currentCount(phone) {
  if (!dbConnected) return null;
  return getNumber(`limit:${phone}`);
}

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
      ...suggestion(s),
    };

    // Consent: the record saved at enrollment wins; otherwise what the page sent with the session.
    const saved = s.customer.id ? await currentConsent(s.customer.id) : null;
    const consent = saved?.consent || s.consent || null;
    event.consent = consent ? { ...consent, source: saved ? "enrollment" : "session", recordedAt: saved?.recordedAt || null } : null;

    let delivery;
    if (!consent?.marketingContact || !consent?.voiceCalls) delivery = { sent: false, reason: consent ? "customer has not allowed promotional phone calls" : "no consent on record" };
    else if (!event.customer.phoneNumber) delivery = { sent: false, reason: "no phone number on the session" };
    else if (!ALLOWED.includes(event.customer.phoneNumber)) delivery = { sent: false, reason: "phone number not in ALLOWED_PHONES" };
    else if (!(await reserveSlot(event.customer.phoneNumber))) {
      const { maxEventsPerCustomer, windowHours } = eventLimits();
      delivery = { sent: false, reason: `limit reached: ${maxEventsPerCustomer} events per customer${windowHours ? ` per ${windowHours} h` : ""}` };
    } else {
      const msg = await customerMessage({ locale: event.customer.locale, suggestion: event.suggestedPaymentMethod, totalYen: event.cart.total.amount });
      if (msg) event.customerMessage = msg;
      try {
        const r = await fetch(QUEUE_URL, { method: "POST", headers: { "content-type": "application/json", ...queueHeaders() }, body: JSON.stringify(event), signal: AbortSignal.timeout(10000) });
        delivery = { sent: r.ok, status: r.status, response: (await r.text()).slice(0, 300) };
      } catch (error) {
        delivery = { sent: false, reason: String(error.message).slice(0, 200) };
      }
      if (!delivery.sent) await decr(`limit:${event.customer.phoneNumber}`); // failed sends don't use up the limit
      delivery.count = await currentCount(event.customer.phoneNumber);
    }

    await putJson(`session:${sessionId}`, { ...s, status: "dropped", droppedAt: event.occurredAt, dropEventId: event.eventId, updatedAt: event.occurredAt });
    await pushEvent({ ...event, delivery });
    const masked = { ...event, customer: { ...event.customer, phoneNumber: maskPhone(event.customer.phoneNumber) } };
    return json(res, 200, { ok: true, stored: dbConnected, event: masked, delivery });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}
