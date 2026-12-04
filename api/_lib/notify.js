// POST /api/notify (rewritten to the resume function by vercel.json; the Hobby plan allows 12 functions).
// After a "yes" on the call, the voice backend sends the customer their cart link by email, WhatsApp or text message:
//   Authorization: Bearer <NOTIFY_API_SECRET>
//   { "Text": "Here is your cart link", "link": "https://<site>/cart/resume?...", "Email": "you@example.com",
//     "MobileNumber": "+91...", "eventId": "...", "channel": "email" }
//   channel: "email" (default, sends to Email), "whatsapp" or "sms" (send to MobileNumber). eventId is optional.
//   Field names in any casing (Text, TExt, text).
// Server-to-server, so no Cognito cookie: the middleware lets this path through and the Bearer secret is checked here.
// To keep it from being used to message anything to anyone, it only sends ReCart /cart/resume links,
// only to addresses in NOTIFY_ALLOWED_EMAILS or phones in NOTIFY_ALLOWED_NUMBERS, and at most
// NOTIFY_MAX_PER_HOUR messages per address or phone.
import { createHash, timingSafeEqual } from "node:crypto";
import { sendGmail } from "./gmail.js";
import { sendTwilio } from "./twilio.js";
import { readBody, json, incr, getJson, putJson } from "./store.js";

const EMAIL = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/;
const PHONE = /^\+[1-9]\d{7,14}$/; // international format: + then 8 to 15 digits
const CHANNELS = ["email", "whatsapp", "sms"];
const maskPhone = (p) => p.replace(/^(\+\d{4})\d+(\d{3})$/, "$1****$2");
const phone = (p) => String(p ?? "").replace(/[\s-]/g, "");
// Read a field whatever its casing: Text / text / TExt, MobileNumber / mobileNumber.
const field = (b, name) => {
  const key = Object.keys(b && typeof b === "object" ? b : {}).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : b[key];
};
const firstLine = (text) => String(text || "Here is your cart link. Your points are already applied.").replace(/\s+/g, " ").trim().slice(0, 500);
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

// Only https ReCart /cart/resume links with the four signed parameters, or the voice backend's short links.
// Short links from the voice backend's link shortener: exactly https://voice-automation-workflow.vercel.app/r/<10 letters or digits>.
// Matched on the whole string, so no query, fragment, port, credentials or trailing slash gets through.
const SHORT_LINK = /^https:\/\/voice-automation-workflow\.vercel\.app\/r\/[0-9A-Za-z]{10}$/;

export function allowedLink(link) {
  if (SHORT_LINK.test(String(link))) return true;
  let u;
  try { u = new URL(String(link)); } catch { return false; }
  const hosts = list(process.env.NOTIFY_LINK_HOSTS || DEFAULT_LINK_HOSTS);
  return u.protocol === "https:" && hosts.includes(u.hostname) && u.pathname === "/cart/resume" && !u.username && !u.password && !u.port &&
    ["sessionId", "eventId", "exp", "sig"].every((k) => u.searchParams.get(k));
}

// WhatsApp and text messages: plain text, the link on its own line so the phone makes it tappable.
export function messageContent(text, link) {
  return `${firstLine(text)}\n${link}\nThank you for shopping with us.`;
}

export function emailContent(text, link) {
  const line = firstLine(text);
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

export async function notify(req, res, { send = sendGmail, sendMessage = sendTwilio } = {}) {
  try {
    if (req.method !== "POST") return json(res, 405, { error: "POST only" });
    if (!authorized(req)) return json(res, 401, { error: "unauthorized" });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: "body must be JSON" }); }
    const channel = String(field(body, "channel") || "email").trim().toLowerCase();
    const link = String(field(body, "link") ?? "").trim();
    const text = field(body, "text");
    const eventId = String(field(body, "eventId") ?? "").slice(0, 80);
    if (!CHANNELS.includes(channel)) return json(res, 400, { error: 'channel must be "email", "whatsapp" or "sms"' });

    // Email goes to Email; WhatsApp and text messages go to MobileNumber.
    const isEmail = channel === "email";
    const to = isEmail ? String(field(body, "email") ?? "").trim() : phone(field(body, "mobileNumber"));
    if (isEmail && !EMAIL.test(to)) return json(res, 400, { error: "Email missing or not valid" });
    if (!isEmail && !PHONE.test(to)) return json(res, 400, { error: "MobileNumber missing or not valid (like +919876543210)" });
    if (!allowedLink(link)) return json(res, 400, { error: "link must be a signed https://<recart site>/cart/resume link or a voice-automation-workflow /r/ short link" });
    const allowed = isEmail ? list(process.env.NOTIFY_ALLOWED_EMAILS) : list(process.env.NOTIFY_ALLOWED_NUMBERS).map(phone);
    if (!allowed.includes(to.toLowerCase())) {
      return json(res, 403, { error: isEmail ? "Email is not in NOTIFY_ALLOWED_EMAILS" : "MobileNumber is not in NOTIFY_ALLOWED_NUMBERS" });
    }
    const shown = isEmail ? maskEmail(to) : maskPhone(to);

    // Retries with the same eventId don't send twice. Counted per channel, so email and WhatsApp can each go out once.
    const sentKey = isEmail ? `notify:sent:${eventId}` : `notify:sent:${channel}:${eventId}`;
    if (eventId && (await getJson(sentKey))) return json(res, 200, { status: "ALREADY_SENT", channel, eventId });
    const max = Number.parseInt(process.env.NOTIFY_MAX_PER_HOUR ?? "10", 10);
    const count = await incr(`notify:count:${to.toLowerCase()}`, 3600);
    if (count !== null && count > max) return json(res, 429, { error: `more than ${max} messages to this ${isEmail ? "address" : "phone"} in an hour` });

    try {
      const detail = isEmail
        ? { smtp: String(await send({ to, ...emailContent(text, link) })).slice(0, 120) }
        : await sendMessage({ channel, to, body: messageContent(text, link) });
      if (eventId) await putJson(sentKey, { at: new Date().toISOString(), to: shown });
      console.log(`notify: ${detail.channel || channel} sent to ${shown}${eventId ? ` for ${eventId}` : ""}`); // never log the link
      return json(res, 200, { status: "SENT", channel, to: shown, eventId: eventId || null, ...detail });
    } catch (e) {
      // Give the caller the provider's reason, so they don't have to ask.
      return json(res, 502, { status: "FAILED", eventId: eventId || null, error: String(e.message).slice(0, 200) });
    }
  } catch (e) {
    return json(res, 500, { error: String(e.message).slice(0, 200) });
  }
}
