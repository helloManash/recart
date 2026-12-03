// Checks a "resume your cart" link from the voice agent's SMS:
//   /cart/resume?sessionId=…&eventId=…&exp=<unix seconds>&sig=<hex HMAC-SHA256 of `${sessionId}.${eventId}.${exp}`>
// DISCOUNT_LINK_SECRET is shared with the queue backend (which signs the link). Server-side only; never logged.
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyResumeLink({ sessionId, eventId, exp, sig } = {}) {
  const secret = process.env.DISCOUNT_LINK_SECRET;
  if (!secret || !sessionId || !eventId || !exp || !sig) return { ok: false, reason: "missing" };
  if (!/^[0-9a-f]{64}$/.test(sig)) return { ok: false, reason: "bad_signature" };

  const expected = createHmac("sha256", secret).update(`${sessionId}.${eventId}.${exp}`).digest();
  if (!timingSafeEqual(expected, Buffer.from(sig, "hex"))) return { ok: false, reason: "bad_signature" };

  const expNum = Number(exp);
  if (!Number.isInteger(expNum) || expNum < Math.floor(Date.now() / 1000)) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true, sessionId, eventId };
}
