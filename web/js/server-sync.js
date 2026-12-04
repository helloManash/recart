// Mirrors checkout sessions to the Vercel database (/api/session) and reports drop-offs (/api/cart-drop),
// which sends a CART_DROP event to the voice queue. Runs alongside the in-browser demo; if the API isn't
// there (e.g. a plain static server) the calls just fail quietly.
const PHONE_KEY = "recart.phone";
export const getPhone = () => localStorage.getItem(PHONE_KEY) || "";
export const setPhone = (v) => localStorage.setItem(PHONE_KEY, String(v || "").replace(/[\s-]/g, ""));

const post = (path, body) => send("POST", path, body);
async function send(method, path, body) {
  try {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) console.warn("ReCart sync", path, r.status, data);
    return data;
  } catch (error) {
    console.warn("ReCart sync", path, error.message);
    return null;
  }
}

export async function snapshot(api, purchaseId) {
  const { purchase, customer, bestOffer } = await api(`/api/purchases/${purchaseId}`);
  const ja = customer?.language === "ja";
  return {
    sessionId: purchaseId,
    customer: { id: customer?.id, name: customer?.name, phoneNumber: getPhone(), locale: ja ? "ja-JP" : "en-US" },
    consent: customer?.consent || null,
    cart: {
      items: (purchase.items || []).map((l) => ({ asin: l.asin, title: l.title?.en || l.title, quantity: l.quantity, amount: l.lineTotalYen })),
      total: { amount: purchase.pricing?.totalYen || 0, currency: "JPY" },
    },
    pointsAccounts: (customer?.points || []).map((pt) => ({
      programName: pt.programName?.en,
      available: pt.balance,
      yenPerPoint: pt.yenPerPoint || 1,
      ...(pt.expiresInDays ? { expiresAt: new Date(Date.now() + pt.expiresInDays * 86400000).toISOString() } : {}),
    })),
    points: bestOffer ? { programName: bestOffer.programName?.en, available: bestOffer.balance, value: { amount: bestOffer.usableYen, currency: "JPY" } } : null,
  };
}

// The shopper left checkout (or a page they paused it on). Sent as the page goes away, so no awaits before the
// fetch: keepalive lets it finish after the tab is gone. /api/session sends the CART_DROP 10 s later unless
// a newer "active" or "placed" (by clientAt, this browser's clock) arrives first. snap: the latest snapshot,
// or null to keep the one the server has.
export function reportExit(sessionId, how, snap = null) {
  if (location.protocol === "file:") return;
  const body = { ...(snap || {}), sessionId, status: "exited", how: String(how || "").slice(0, 40), clientAt: Date.now() };
  fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true, credentials: "same-origin" }).catch(() => {});
}

// Only the tab that produced the event calls this (not the tabs that hear it over BroadcastChannel).
export async function syncEvent(api, event) {
  if (location.protocol === "file:") return;
  if (event.type === "checkout.viewed" || event.type === "checkout.returned" || event.type === "checkout.paused") {
    const clientAt = Date.now(); // before the snapshot: it marks when the shopper came back or paused
    await post("/api/session", { ...(await snapshot(api, event.purchaseId)), status: "active", clientAt });
  } else if (event.type === "checkout.abandoned") {
    const result = await post("/api/cart-drop", { sessionId: event.purchaseId, session: await snapshot(api, event.purchaseId) });
    if (result?.event) window.dispatchEvent(new CustomEvent("recart-cart-drop", { detail: result }));
  } else if (event.type === "account.enrolled") {
    // Save the consent the shopper gave (or already had) when they enrolled this account.
    const { consent } = await api(`/api/accounts?customerId=${encodeURIComponent(event.customerId)}`);
    await post("/api/consent", { customerId: event.customerId, phoneNumber: getPhone(), program: event.program, consent, source: "enrollment", termsAccepted: true });
  } else if (event.type === "account.unenrolled") {
    await send("DELETE", "/api/consent", { customerId: event.customerId, program: event.program });
  } else if ((event.type === "order.placed" || event.type === "order.recovered") && event.purchaseId) {
    const clientAt = Date.now();
    await post("/api/session", { ...(await snapshot(api, event.purchaseId)), status: "placed", clientAt });
  }
}
