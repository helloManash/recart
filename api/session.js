// POST /api/session: save (or update) a checkout session: customer, cart, points.
import { withAuth } from "./_lib/auth.js";
import { putJson, getJson, readBody, cleanSession, json, sameOrigin, dbConnected } from "./_lib/store.js";

async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
  try {
    const body = await readBody(req);
    const s = cleanSession(body);
    if (!s.sessionId) return json(res, 400, { error: "sessionId is required" });
    const prev = (await getJson(`session:${s.sessionId}`)) || {};
    const status = ["active", "placed"].includes(body.status) ? body.status : prev.status || "active";
    const session = { ...prev, ...s, status, createdAt: prev.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
    await putJson(`session:${s.sessionId}`, session);
    return json(res, 200, { ok: true, stored: dbConnected, status });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}

// Only signed-in ReCart testers (see api/_lib/auth.js); the middleware checks too.
export default withAuth(handler);
