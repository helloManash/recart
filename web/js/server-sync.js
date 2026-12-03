// Mirrors checkout sessions to the Vercel database (/api/session) and reports drop-offs (/api/cart-drop),
// which sends a CART_DROP event to the voice queue. Runs alongside the in-browser demo; if the API isn't
// there (e.g. a plain static server) the calls just fail quietly.
const PHONE_KEY = "recart.phone";
export const getPhone = () => localStorage.getItem(PHONE_KEY) || "";
export const setPhone = (v) => localStorage.setItem(PHONE_KEY, String(v || "").replace(/[\s-]/g, ""));

async function post(path, body) {
  try {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) console.warn("ReCart sync", path, r.status, data);
    return data;
  } catch (error) {
    console.warn("ReCart sync", path, error.message);
    return null;
  }
}

async function snapshot(api, purchaseId) {
  const { purchase, customer, bestOffer } = await api(`/api/purchases/${purchaseId}`);
  const ja = customer?.language === "ja";
  return {
    sessionId: purchaseId,
    customer: { id: customer?.id, name: customer?.name, phoneNumber: getPhone(), locale: ja ? "ja-JP" : "en-US" },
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

// Only the tab that produced the event calls this (not the tabs that hear it over BroadcastChannel).
export async function syncEvent(api, event) {
  if (location.protocol === "file:") return;
  if (event.type === "checkout.viewed" || event.type === "checkout.returned") {
    await post("/api/session", { ...(await snapshot(api, event.purchaseId)), status: "active" });
  } else if (event.type === "checkout.abandoned") {
    const result = await post("/api/cart-drop", { sessionId: event.purchaseId, session: await snapshot(api, event.purchaseId) });
    if (result?.event) window.dispatchEvent(new CustomEvent("recart-cart-drop", { detail: result }));
  } else if ((event.type === "order.placed" || event.type === "order.recovered") && event.purchaseId) {
    await post("/api/session", { ...(await snapshot(api, event.purchaseId)), status: "placed" });
  }
}
