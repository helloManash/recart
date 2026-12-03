// POST /api/resume-complete { sessionId, eventId }: an order was placed from a /cart/resume link.
// Marks the original session placed, so the same link shows "not valid" from now on.
import { withAuth } from "./_lib/auth.js";
import { getJson, putJson, json, sameOrigin, readBody } from "./_lib/store.js";

async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
  const body = await readBody(req);
  const sessionId = String(body.sessionId || "").slice(0, 128);
  const eventId = String(body.eventId || "").slice(0, 64);
  const record = sessionId ? await getJson(`session:${sessionId}`) : null;
  if (!record || !record.eventId || record.eventId !== eventId) return json(res, 404, { error: "Unknown session" });
  if (record.status !== "placed") {
    const now = new Date().toISOString();
    await putJson(`session:${sessionId}`, { ...record, status: "placed", orderPlacedAt: now, placedVia: "resume-link", updatedAt: now });
  }
  return json(res, 200, { ok: true });
}

export default withAuth(handler);
