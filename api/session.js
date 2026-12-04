// POST /api/session: save (or update) a checkout session: customer, cart, points, and where the shopper is.
//   status "active": on checkout, back on checkout, or paused on another store page. "placed": ordered.
//   status "exited": left checkout (tab closing, or on the way to the home page or cart). CART_DROP goes out
//   DROP_AFTER_SECONDS (default 10) later, unless an "active" or "placed" with a later clientAt (the
//   browser's clock, so both sides compare on one clock) arrives first. The wait runs here, so a closed tab
//   still gets its CART_DROP.
import { withAuth } from "./_lib/auth.js";
import { dropSession } from "./cart-drop.js";
import { putJson, getJson, getNumber, readBody, cleanSession, json, sameOrigin, dbConnected } from "./_lib/store.js";

export function dropAfterMs() {
  const n = Number.parseFloat(process.env.DROP_AFTER_SECONDS ?? "10");
  return (Number.isFinite(n) && n >= 0 && n <= 20 ? n : 10) * 1000; // vercel.json gives this function 60 s
}
const clientTime = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : Date.now());

// Vercel's waitUntil (what @vercel/functions uses): answer now, keep the function alive for the wait.
function waitUntil(promise) {
  const ctx = globalThis[Symbol.for("@vercel/request-context")]?.get?.();
  if (typeof ctx?.waitUntil !== "function") return false;
  ctx.waitUntil(promise);
  return true;
}

async function dropLater({ sessionId, clientAt, user, fallback }) {
  await new Promise((r) => setTimeout(r, dropAfterMs()));
  if (dbConnected) {
    const [lastExit, alive] = await Promise.all([getNumber(`exit:${sessionId}`), getNumber(`alive:${sessionId}`)]);
    if (lastExit !== clientAt) return { skipped: "left again since; that exit has its own timer" };
    if (alive >= clientAt) return { skipped: "came back to checkout, paused on another page, or ordered" };
  }
  const r = await dropSession({ sessionId, user, fallback });
  console.log(`session ${sessionId}: drop after exit: ${r.body.skipped || (r.body.delivery?.sent ? "sent" : "not sent")}`);
  return r.body;
}

async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
  try {
    const body = await readBody(req);
    const s = cleanSession(body);
    if (!s.sessionId) return json(res, 400, { error: "sessionId is required" });
    const key = `session:${s.sessionId}`;
    const prev = (await getJson(key)) || {};
    const asked = ["active", "placed", "exited"].includes(body.status) ? body.status : null;
    const clientAt = clientTime(body.clientAt);
    // A placed order stays placed (the page going away after ordering sends an exit too).
    const status = prev.status === "placed" && asked !== "placed" ? "placed" : asked || prev.status || "active";
    // An exit sent while the page closes may carry no cart; keep the one saved earlier.
    const fields = body.cart || !prev.cart ? s : { sessionId: s.sessionId };
    const now = new Date().toISOString();
    const session = { ...prev, ...fields, status, createdAt: prev.createdAt || now, updatedAt: now };
    if (status === "exited") Object.assign(session, { exitedAt: now, exitHow: String(body.how || "").slice(0, 40) });
    await putJson(key, session);
    if (asked === "active" || asked === "placed") await putJson(`alive:${s.sessionId}`, clientAt);
    if (status !== "exited" || prev.dropEventId) return json(res, 200, { ok: true, stored: dbConnected, status });

    await putJson(`exit:${s.sessionId}`, clientAt);
    const later = dropLater({ sessionId: s.sessionId, clientAt, user: req.user, fallback: session });
    if (waitUntil(later.catch((error) => console.log(`session ${s.sessionId}: drop failed: ${String(error.message).slice(0, 200)}`)))) {
      return json(res, 202, { ok: true, stored: dbConnected, status, dropInSeconds: dropAfterMs() / 1000 });
    }
    return json(res, 200, { ok: true, stored: dbConnected, status, drop: await later });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}

// Only signed-in ReCart testers (see api/_lib/auth.js); the middleware checks too.
export default withAuth(handler);
