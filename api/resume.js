// GET /cart/resume (rewritten here by vercel.json): the link in the SMS the voice agent sends after a "yes".
// Checks the signed link, loads that session from the database, and shows its cart with the recommended
// points already applied. Amounts and the points program come from the stored record, never from the URL.
// The URL carries a signature: no-referrer, noindex, no-store, and it is never logged.
// POST /api/resume { sessionId, eventId }: an order was placed from the link; mark the session placed so
// the link shows "not valid" from then on. (Same function as the page: the Hobby plan allows 12 functions.)
// POST /api/notify (vercel.json rewrite): sends that link to the customer by email, WhatsApp or text message; see api/_lib/notify.js. It is called
// server-to-server by the voice backend, so it checks its own Bearer secret instead of a sign-in cookie.
import { withAuth } from "./_lib/auth.js";
import { isNotifyRequest, notify } from "./_lib/notify.js";
import { verifyResumeLink } from "./_lib/resume-link.js";
import { getJson, putJson, json, sameOrigin, readBody } from "./_lib/store.js";

// Points program names in the event -> the program ids the store's checkout uses.
const PROGRAM_IDS = { "V POINT": "VPoints", "Recruit Points": "RecruitPoints", "d POINT": "DocomoPoints" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const yen = (n) => `¥${Math.round(Number(n) || 0).toLocaleString("en-US")}`;

function page(title, body) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(title)}</title><link rel="stylesheet" href="/css/store.css">
</head><body class="store">
<header class="az-header"><div class="az-top"><a class="az-logo" href="/store/">amazon<span>.co.jp</span></a></div></header>
<main class="az-page" style="max-width:760px">${body}</main>
<div class="demo-footer">Hackathon demo · not affiliated with a real store · synthetic data</div>
</body></html>`;
}

function send(res, status, html) {
  res.statusCode = status;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-robots-tag", "noindex, nofollow");
  res.end(html);
}

// Same answer for every failure: no hint about which check failed, and no cart data.
const notValid = (res) => send(res, 200, page("Link not valid", `<div class="az-box resume-bad"><h1>This link has expired or is not valid</h1>
  <p><a class="az-btn" style="display:inline-block;width:auto;padding:9px 22px" href="/store/cart.html">Go to your cart</a></p></div>`));

async function complete(req, res) {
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

async function handler(req, res) {
  if (req.method === "POST") return complete(req, res);
  if (req.method !== "GET") return notValid(res);
  const q = new URL(req.url, "https://x").searchParams;
  const link = verifyResumeLink({ sessionId: q.get("sessionId") || "", eventId: q.get("eventId") || "", exp: q.get("exp") || "", sig: q.get("sig") || "" });
  if (!link.ok) return notValid(res);

  const record = await getJson(`session:${link.sessionId}`);
  if (!record || !record.eventId || record.eventId !== link.eventId) return notValid(res);
  if (record.status === "placed" || record.orderPlacedAt) return notValid(res); // already ordered: the link is used up
  const s = record.suggestion;
  const program = s && PROGRAM_IDS[s.pointsProgramName];
  const items = (record.cart?.items || []).filter((i) => i.asin && i.quantity > 0);
  if (!program || !items.length) return notValid(res);

  if (!record.linkOpenedAt) await putJson(`session:${link.sessionId}`, { ...record, linkOpenedAt: new Date().toISOString() });

  const total = Number(record.cart.total?.amount) || 0;
  const applied = Math.min(Number(s.pointsValue?.amount) || 0, total);
  const left = total - applied;
  // Only what the checkout button needs, never the raw record (no phone, consent or event data).
  const restore = { sessionId: link.sessionId, eventId: link.eventId, customerId: record.customer?.id || "", items: items.map((i) => ({ asin: i.asin, quantity: i.quantity })), program, pointsYen: applied };

  send(res, 200, page("Your cart, with points applied", `
  <div class="az-box resume">
    <h1>Welcome back, your cart is saved</h1>
    <p class="muted">We kept your items and applied your points. Check the details and place your order.</p>
    <table class="resume-items">${items.map((i) => `<tr><td>${esc(i.title || i.asin)}</td><td>Qty ${Number(i.quantity)}</td><td class="r">${yen(i.amount)}</td></tr>`).join("")}</table>
    <div class="resume-sum">
      <div><span>Cart total</span><b>${yen(total)}</b></div>
      <div class="resume-pts"><span>${esc(yen(applied))} applied with ${esc(s.pointsProgramName)}</span><b>-${yen(applied)}</b></div>
      <div class="resume-left"><span>Left to pay</span><b>${yen(left)}</b></div>
    </div>
    <button class="az-btn" id="resume-checkout" style="margin-top:14px" disabled>Checkout</button>
    <div class="wiz-err" id="resume-err" hidden></div>
  </div>
  <script type="application/json" id="resume-data">${JSON.stringify(restore).replace(/</g, "\\u003c")}</script>
  <script type="module" src="/js/resume.js"></script>`));
}

const page_ = withAuth(handler);
export default function resume(req, res) {
  return isNotifyRequest(req) ? notify(req, res) : page_(req, res);
}
