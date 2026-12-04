// Which ways of leaving checkout count as a drop-off. A CART_DROP goes out 10 s after the shopper
//   - closes the checkout tab, or
//   - goes from checkout to the home page or the cart.
// Any other store page (points, account, a product, ...) pauses it until they go on to the home page or
// cart, or close that tab too. Coming back to checkout or placing the order cancels it.
//
// The note lives in sessionStorage: it follows this tab from page to page and is gone when the tab closes.
// "pending": just left a page with a checkout open; the next page in this tab decides.
// "armed": on its way (on the home page or cart). "paused": on some other store page.
import { api, exitCheckout } from "/js/common.js";
import { reportExit } from "/js/server-sync.js";

const KEY = "recart.leftCheckout";
const DROP_PAGES = ["/store/", "/store/index.html", "/store/cart.html"];
export const isDropPage = (path = location.pathname) => DROP_PAGES.includes(path);

export function readLeft() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}
export function markLeft(purchaseId, state, how) {
  sessionStorage.setItem(KEY, JSON.stringify({ purchaseId, state, how, at: Date.now() }));
}
export function clearLeft() {
  sessionStorage.removeItem(KEY);
}

// The checkout page calls this as it goes away (tab closing or navigating; it can't tell which).
// The server starts its 10 s timer now; the next page in this tab, if there is one, keeps or cancels it.
export function leaveCheckout(purchaseId, how, snapshot = null) {
  reportExit(purchaseId, how, snapshot); // first: when the tab is closing, this is the one that matters
  markLeft(purchaseId, "pending", how);
  try {
    exitCheckout(purchaseId, how);
  } catch (error) {
    console.warn("ReCart exit", error);
  }
}

// A shopper who left checkout earlier in this tab and is about to leave this page: from a paused page this
// may be the tab closing, so start the timer again (the next page cancels it if it isn't home or cart).
function leavingPage() {
  const left = readLeft();
  if (left?.state === "paused") leaveCheckout(left.purchaseId, "closed-or-left-other-page");
}

// Every store page except checkout runs this on load (and when shown again from the back/forward cache).
async function arrived() {
  const left = readLeft();
  if (!left) return;
  let status;
  try {
    status = (await api(`/api/purchases/${encodeURIComponent(left.purchaseId)}`)).purchase.status;
  } catch {
    return clearLeft(); // demo reset or unknown purchase
  }
  if (status === "placed" || status === "abandoned") return clearLeft(); // done, one way or the other
  if (isDropPage()) {
    if (left.state === "paused") {
      leaveCheckout(left.purchaseId, "went-to-" + (location.pathname.endsWith("cart.html") ? "cart" : "home"));
      markLeft(left.purchaseId, "armed", left.how);
    } else if (left.state === "pending") markLeft(left.purchaseId, "armed", left.how);
  } else if (left.state === "pending") {
    markLeft(left.purchaseId, "paused", left.how);
    await api("/api/spc/pause", { purchaseId: left.purchaseId }); // checkout.paused: the server cancels its timer
  }
}

export function watchLeftCheckout() {
  if (location.pathname.endsWith("/spc.html")) return;
  const run = () => arrived().catch((error) => console.warn("ReCart", error));
  run();
  window.addEventListener("pageshow", (e) => e.persisted && run());
  window.addEventListener("pagehide", leavingPage);
}
