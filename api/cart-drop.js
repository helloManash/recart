// POST /api/cart-drop: the shopper left checkout without ordering. Builds a CART_DROP event,
// stores it, and sends it to the voice queue (QUEUE_URL). Sends at most once per session.
import { withAuth } from "./_lib/auth.js";
import { callTarget } from "./_lib/profile.js";
import { randomUUID } from "node:crypto";
import { chooseBestPoints } from "./_lib/choose.js";
import { customerMessage } from "./_lib/message.js";
import { currentConsent } from "./consent.js";
import { putJson, getJson, pushEvent, readBody, cleanSession, json, sameOrigin, dbConnected, incr, decr, del, getNumber, eventLimits, maskPhone } from "./_lib/store.js";

// Queue auth: QUEUE_API_KEY is sent as "Authorization: Bearer <key>", or as the raw key in the header named
// by QUEUE_AUTH_HEADER (e.g. x-api-key). Set both in Vercel; never in code.
function queueHeaders() {
  const key = process.env.QUEUE_API_SECRET || process.env.QUEUE_API_KEY;
  const header = (process.env.QUEUE_AUTH_HEADER || "authorization").toLowerCase();
  if (!key) return {};
  return { [header]: header === "authorization" && !/^\w+ /.test(key) ? `Bearer ${key}` : key };
}

// The queue accepts exactly these fields (anything else is a 400). Our own log keeps the extras
// (reason, alternatives, consent, message). Amounts: yen has no minor unit, so yen is the smallest unit.
export function queuePayload(e) {
  const m = e.suggestedPaymentMethod;
  return {
    schemaVersion: e.schemaVersion,
    eventId: e.eventId,
    eventType: e.eventType,
    occurredAt: e.occurredAt,
    sessionId: e.sessionId.slice(0, 128),
    // email: the signed-in tester's, so the voice backend can email the cart link (POST /api/notify) after a "yes".
    customer: { phoneNumber: e.customer.phoneNumber, locale: e.customer.locale, ...(e.customer.email ? { email: e.customer.email } : {}) },
    cart: { total: { amount: Math.round(e.cart.total.amount), currency: e.cart.total.currency } },
    ...(m ? { suggestedPaymentMethod: { type: "POINTS", pointsProgramName: m.pointsProgramName, pointsAvailable: Math.max(0, Math.round(m.pointsAvailable)), pointsValue: { amount: Math.round(m.pointsValue.amount), currency: e.cart.total.currency } } } : {}),
  };
}

// POST with the same eventId up to 3 times; only 5xx and network errors are retried.
// 202 = call started, 200 = duplicate (already handled): both count as sent. Logs only eventId and status.
async function sendToQueue(event) {
  const body = JSON.stringify(queuePayload(event));
  let last;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const r = await fetch(QUEUE_URL, { method: "POST", headers: { "content-type": "application/json", ...queueHeaders() }, body, signal: AbortSignal.timeout(8000) });
      const text = (await r.text()).slice(0, 4000);
      console.log(`cart-drop ${event.eventId} attempt ${attempt}: HTTP ${r.status}`);
      last = { sent: r.status === 202 || r.status === 200, status: r.status, response: text, attempts: attempt };
      if (r.status < 500) return last;
      if (r.status === 502) last.note = "request was valid; the queue could not start the call";
    } catch (error) {
      console.log(`cart-drop ${event.eventId} attempt ${attempt}: network error`);
      last = { sent: false, reason: String(error.message).slice(0, 200), attempts: attempt };
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 2000));
  }
  return last;
}
// The signed-in user's email from the verified Cognito ID token (never from the page), lowercased; "" if none.
export function signedInEmail(user) {
  const e = String(user?.email || "").trim().toLowerCase();
  return /^[^\s@<>()",;:]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/.test(e) ? e : "";
}
const maskEmail = (e) => (e ? e.replace(/^(.).*(@.*)$/, "$1…$2") : e);

const QUEUE_URL = process.env.QUEUE_URL || "https://voice-automation-workflow.vercel.app/api/queue";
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
  if (maxEventsPerCustomer > 0 && n > maxEventsPerCustomer) { // 0 = no limit (still counted, for /api/events)
    await decr(`limit:${phone}`);
    return false;
  }
  return true;
}
async function currentCount(phone) {
  if (!dbConnected) return null;
  return getNumber(`limit:${phone}`);
}

// Builds, sends and stores the CART_DROP for one session, at most once. Used by POST /api/cart-drop (a page saw
// the drop-off) and by /api/session's timer (tab closed, or checkout -> home page or cart). user: the verified
// Cognito user of the request; fallback: the session to use when none is stored. Returns { status, body }.
export async function dropSession({ sessionId, user, fallback }) {
  const stored = await getJson(`session:${sessionId}`);
  if (stored?.status === "placed") return { status: 200, body: { ok: true, skipped: "order already placed" } };
  if (stored?.dropEventId) return { status: 200, body: { ok: true, skipped: "already sent", eventId: stored.dropEventId } };
  // The page's timer and the server's can fire together: only the first one goes on.
  if (dbConnected && (await incr(`dropping:${sessionId}`, 600)) > 1) return { status: 200, body: { ok: true, skipped: "already being sent" } };
  try {
    return await buildAndSend(sessionId, stored?.cart ? stored : { ...fallback, ...(stored || {}), cart: fallback.cart, customer: fallback.customer }, user);
  } catch (error) {
    await del(`dropping:${sessionId}`).catch(() => {});
    throw error;
  }
}

async function buildAndSend(sessionId, s, user) {
    // Call the number the signed-in tester saved on Your Account (or their sign-in number), not one the page sent.
    const own = await callTarget(user);
    if (own.phone) s.customer = { ...s.customer, phoneNumber: own.phone };

    const event = {
      schemaVersion: "1.0",
      eventId: randomUUID(),
      eventType: "CART_DROP",
      occurredAt: new Date().toISOString(),
      sessionId,
      customer: { phoneNumber: s.customer.phoneNumber, locale: s.customer.locale, ...(signedInEmail(user) ? { email: signedInEmail(user) } : {}) },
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
    else if (!own.saved && !ALLOWED.includes(event.customer.phoneNumber)) delivery = { sent: false, reason: "phone number not in ALLOWED_PHONES and not saved on Your Account" };
    else if (!(await reserveSlot(event.customer.phoneNumber))) {
      const { maxEventsPerCustomer, windowHours } = eventLimits();
      delivery = { sent: false, reason: `limit reached: ${maxEventsPerCustomer} events per customer${windowHours ? ` per ${windowHours} h` : ""}` };
    } else {
      const msg = await customerMessage({ locale: event.customer.locale, suggestion: event.suggestedPaymentMethod, totalYen: event.cart.total.amount });
      if (msg) event.customerMessage = msg;
      delivery = await sendToQueue(event);
      if (!delivery.sent) await decr(`limit:${event.customer.phoneNumber}`); // failed sends don't use up the limit
      delivery.count = await currentCount(event.customer.phoneNumber);
    }

    // eventId + the recommended points are what /cart/resume uses when the customer opens the SMS link.
    const m = event.suggestedPaymentMethod;
    const recommended = m ? { pointsProgramName: m.pointsProgramName, pointsAvailable: m.pointsAvailable, pointsValue: m.pointsValue, pointsToUse: m.pointsToUse ?? null } : null;
    await putJson(`session:${sessionId}`, { ...s, status: "dropped", droppedAt: event.occurredAt, dropEventId: event.eventId, eventId: event.eventId, linkOpenedAt: null, suggestion: recommended, updatedAt: event.occurredAt });
    // Our event log and the page only ever see the email masked.
    const logged = { ...event, customer: { ...event.customer, ...(event.customer.email ? { email: maskEmail(event.customer.email) } : {}) } };
    await pushEvent({ ...logged, delivery, requestedBy: user?.email || null });
    const masked = { ...logged, customer: { ...logged.customer, phoneNumber: maskPhone(event.customer.phoneNumber) } };
    return { status: 200, body: { ok: true, stored: dbConnected, event: masked, delivery } };
}

async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
  try {
    const body = await readBody(req);
    const sessionId = String(body.sessionId || "").slice(0, 80);
    if (!sessionId) return json(res, 400, { error: "sessionId is required" });
    const r = await dropSession({ sessionId, user: req.user, fallback: { ...cleanSession({ ...body.session, sessionId }), status: "active" } });
    return json(res, r.status, r.body);
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}

// Only signed-in ReCart testers (see api/_lib/auth.js); the middleware checks too.
export default withAuth(handler);
