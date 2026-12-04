// POST /api/notify (rewritten to the resume function by vercel.json; the Hobby plan allows 12 functions).
// After a "yes" on the call, the voice backend sends the customer their cart link by email:
//   Authorization: Bearer <NOTIFY_API_SECRET>
//   { "Text": "Here is your cart link", "link": "https://<site>/cart/resume?...", "Email": "you@example.com",
//     "MobileNumber": "+91...", "eventId": "..." }            (MobileNumber and eventId are optional)
// Server-to-server, so no Cognito cookie: the middleware lets this path through and the Bearer secret is checked here.
// To keep it from being used to email anything to anyone, it only sends ReCart /cart/resume links,
// only to addresses in NOTIFY_ALLOWED_EMAILS, and at most NOTIFY_MAX_PER_HOUR emails per address.
import { createHash, timingSafeEqual } from "node:crypto";
import { sendGmail } from "./gmail.js";
import { readBody, json, incr, getJson, putJson } from "./store.js";

const EMAIL = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/;
const DEFAULT_LINK_HOSTS = "agentic-amazon-recart.vercel.app,recart-gamma.vercel.app";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const list = (v) => String(v || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const digest = (s) => createHash("sha256").update(String(s)).digest();
const maskEmail = (e) => e.replace(/^(.).*(@.*)$/, "$1…$2");

export function isNotifyRequest(req) {
  const u = new URL(req.url || "/", "https://x");
  return u.pathname === "/api/notify" || u.searchParams.get("route") === "notify";
}

// Constant-time Bearer check. No secret configured = every request is refused.
function authorized(req) {
  const secret = process.env.NOTIFY_API_SECRET;
  const m = /^Bearer (.+)$/.exec(req.headers?.authorization || "");
  return Boolean(secret && m && timingSafeEqual(digest(m[1]), digest(secret)));
}

// Only https ReCart /cart/resume links with the four signed parameters.
export function allowedLink(link) {
  let u;
  try { u = new URL(String(link)); } catch { return false; }
  const hosts = list(process.env.NOTIFY_LINK_HOSTS || DEFAULT_LINK_HOSTS);
  return u.protocol === "https:" && hosts.includes(u.hostname) && u.pathname === "/cart/resume" && !u.username && !u.password && !u.port &&
    ["sessionId", "eventId", "exp", "sig"].every((k) => u.searchParams.get(k));
}

export function emailContent(text, link) {
  const line = String(text || "Here is your cart link. Your points are already applied.").replace(/\s+/g, " ").trim().slice(0, 500);
  return {
    subject: "Your cart is saved, with your points applied",
    text: `${line}\n\n${link}\n\nThank you for shopping with us.\n(Hackathon demo, synthetic data.)\n`,
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;font-size:15px;color:#0f1111">
<p>${esc(line)}</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#ffd814;color:#0f1111;padding:10px 22px;border-radius:20px;text-decoration:none">Open my cart</a></p>
<p style="font-size:12px;color:#565959">Or paste this link: ${esc(link)}</p>
<p>Thank you for shopping with us.</p>
<p style="font-size:11px;color:#565959">Hackathon demo, synthetic data.</p>
</body></html>`,
  };
}

export async function notify(req, res, { send = sendGmail } = {}) {
  try {
    if (req.method !== "POST") return json(res, 405, { error: "POST only" });
    if (!authorized(req)) return json(res, 401, { error: "unauthorized" });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: "body must be JSON" }); }
    const email = String(body?.Email ?? body?.email ?? "").trim();
    const link = String(body?.link ?? body?.Link ?? "").trim();
    const text = body?.Text ?? body?.text;
    const eventId = String(body?.eventId ?? "").slice(0, 80);

    if (!EMAIL.test(email)) return json(res, 400, { error: "Email missing or not valid" });
    if (!allowedLink(link)) return json(res, 400, { error: "link must be a signed https://<recart site>/cart/resume link" });
    if (!list(process.env.NOTIFY_ALLOWED_EMAILS).includes(email.toLowerCase())) {
      return json(res, 403, { error: "Email is not in NOTIFY_ALLOWED_EMAILS" });
    }

    // Retries with the same eventId don't send twice.
    if (eventId && (await getJson(`notify:sent:${eventId}`))) return json(res, 200, { status: "ALREADY_SENT", eventId });
    const max = Number.parseInt(process.env.NOTIFY_MAX_PER_HOUR ?? "10", 10);
    const count = await incr(`notify:count:${email.toLowerCase()}`, 3600);
    if (count !== null && count > max) return json(res, 429, { error: `more than ${max} emails to this address in an hour` });

    const content = emailContent(text, link);
    try {
      const reply = await send({ to: email, ...content });
      if (eventId) await putJson(`notify:sent:${eventId}`, { at: new Date().toISOString(), to: maskEmail(email) });
      console.log(`notify: sent to ${maskEmail(email)}${eventId ? ` for ${eventId}` : ""}`); // never log the link
      return json(res, 200, { status: "SENT", channel: "email", to: maskEmail(email), eventId: eventId || null, smtp: String(reply).slice(0, 120) });
    } catch (e) {
      // Give the caller the provider's reason, so they don't have to ask.
      return json(res, 502, { status: "FAILED", eventId: eventId || null, error: String(e.message).slice(0, 200) });
    }
  } catch (e) {
    return json(res, 500, { error: String(e.message).slice(0, 200) });
  }
}
