// Shared pieces of the demo storefront: header, cart (kept in localStorage), product art, ratings.
import { api, yen, escapeHtml, currentCustomerId, setCustomerId, onEvents, exitCheckout } from "/js/common.js";
import { getPhone, setPhone } from "/js/server-sync.js";
import { watchLeftCheckout } from "/js/checkout-exit.js";

export { api, yen, escapeHtml, currentCustomerId, onEvents, exitCheckout };

// Left checkout earlier in this tab? Home page and cart keep the drop-off going; other pages pause it.
watchLeftCheckout();

const CART_KEY = "recart.cart";
const ORDERS_KEY = "recart.orders";

export function getCart() {
  try {
    return JSON.parse(localStorage.getItem(CART_KEY) || "[]");
  } catch {
    return [];
  }
}
export function saveCart(lines) {
  localStorage.setItem(CART_KEY, JSON.stringify(lines.filter((l) => l.quantity > 0)));
  updateCartCount();
}
export function addToCart(asin, quantity = 1) {
  const lines = getCart();
  const line = lines.find((l) => l.asin === asin);
  if (line) line.quantity = Math.min(10, line.quantity + quantity);
  else lines.push({ asin, quantity });
  saveCart(lines);
}
export function setQuantity(asin, quantity) {
  const lines = getCart();
  const line = lines.find((l) => l.asin === asin);
  const n = Math.max(0, Math.min(10, quantity));
  if (line) line.quantity = n;
  else if (n > 0) lines.push({ asin, quantity: n });
  saveCart(lines);
}
export function cartQuantity(asin) {
  return getCart().find((l) => l.asin === asin)?.quantity || 0;
}
// The yellow "− 1 +" pill. At quantity 1 the minus becomes a bin. Buttons carry data-step and data-id.
export function qtyStepper(asin, quantity) {
  return `<span class="qty" data-qty="${asin}"><button type="button" data-step="-1" data-id="${asin}" aria-label="${quantity === 1 ? "Delete" : "Decrease quantity"}">${quantity === 1 ? "🗑" : "−"}</button><span>${quantity}</span><button type="button" data-step="1" data-id="${asin}" aria-label="Increase quantity" ${quantity >= 10 ? "disabled" : ""}>+</button></span>`;
}
export function clearCart() {
  saveCart([]);
}
export function cartCount() {
  return getCart().reduce((n, l) => n + l.quantity, 0);
}
function updateCartCount() {
  const el = document.getElementById("cart-count");
  if (el) el.textContent = cartCount();
}

export function saveOrder(order) {
  const orders = getOrders();
  orders.unshift(order);
  localStorage.setItem(ORDERS_KEY, JSON.stringify(orders.slice(0, 30)));
}
export function getOrders() {
  try {
    return JSON.parse(localStorage.getItem(ORDERS_KEY) || "[]").filter((o) => o.customerId === currentCustomerId());
  } catch {
    return [];
  }
}

export function lang(customer) {
  return customer?.language === "ja" ? "ja" : "en";
}
export function title(product, l) {
  return escapeHtml(product.title[l] || product.title.en);
}

export function stars(rating, reviews) {
  const full = Math.floor(rating);
  const half = rating - full >= 0.5;
  let s = "";
  for (let i = 0; i < 5; i += 1) s += i < full ? "★" : i === full && half ? "⯪" : "☆";
  return `<span class="stars" title="${rating} out of 5">${s}</span> <a class="reviews">${reviews.toLocaleString("en-US")}</a>`;
}

export function priceHtml(p) {
  const [whole] = String(p.priceYen.toLocaleString("en-US")).split(".");
  const off = p.listYen ? Math.round((1 - p.priceYen / p.listYen) * 100) : 0;
  return `${off ? `<span class="deal">-${off}%</span> ` : ""}<span class="price"><sup>¥</sup>${whole}</span>${p.listYen ? ` <span class="list">List: <s>${yen(p.listYen)}</s></span>` : ""}`;
}

export function deliveryText(product, days = 1) {
  const d = new Date(Date.now() + days * 86400000);
  const day = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  return product.prime ? `<span class="prime">✓prime</span> FREE delivery <b>${day}</b>` : `Delivery <b>${new Date(Date.now() + 3 * 86400000).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</b>`;
}

// Simple product illustrations, so the store doesn't depend on any image host.
const ART = {
  bottle: '<rect x="80" y="40" width="40" height="18" rx="4" fill="#2a3442"/><rect x="70" y="56" width="60" height="124" rx="18" fill="#243b6b"/><rect x="78" y="80" width="10" height="80" rx="5" fill="#ffffff33"/>',
  earbuds: '<rect x="45" y="95" width="110" height="65" rx="30" fill="#f2f2f2" stroke="#ccc" stroke-width="3"/><line x1="45" y1="120" x2="155" y2="120" stroke="#ccc" stroke-width="3"/><circle cx="80" cy="70" r="20" fill="#fff" stroke="#bbb" stroke-width="3"/><rect x="74" y="78" width="12" height="35" rx="6" fill="#fff" stroke="#bbb" stroke-width="3"/><circle cx="125" cy="70" r="20" fill="#fff" stroke="#bbb" stroke-width="3"/><rect x="119" y="78" width="12" height="35" rx="6" fill="#fff" stroke="#bbb" stroke-width="3"/>',
  sponge: '<g transform="rotate(-8 100 110)"><rect x="40" y="70" width="120" height="30" rx="6" fill="#2e8b57"/><rect x="40" y="98" width="120" height="44" rx="6" fill="#ffd23f"/></g><g transform="rotate(6 100 150)"><rect x="55" y="120" width="110" height="22" rx="5" fill="#1f6fb2"/><rect x="55" y="140" width="110" height="34" rx="5" fill="#ff8fab"/></g>',
  tea: '<rect x="50" y="50" width="100" height="120" rx="6" fill="#4f7d3a"/><rect x="50" y="50" width="100" height="26" rx="6" fill="#36592a"/><circle cx="100" cy="122" r="26" fill="#e8f2d8"/><path d="M90 122 q10 -22 20 0 q-10 14 -20 0z" fill="#4f7d3a"/>',
  shoes: '<path d="M30 140 q10 -50 50 -55 q20 20 50 22 q35 5 45 28 v15 h-145z" fill="#e4572e"/><rect x="30" y="150" width="145" height="14" rx="6" fill="#fff" stroke="#ddd" stroke-width="2"/><path d="M80 95 l10 18 M95 98 l8 16 M110 102 l6 14" stroke="#fff" stroke-width="4" stroke-linecap="round"/>',
  book: '<rect x="60" y="35" width="90" height="135" rx="4" fill="#f4a259"/><rect x="60" y="35" width="12" height="135" fill="#d9822b"/><rect x="82" y="60" width="56" height="8" rx="3" fill="#fff"/><rect x="82" y="76" width="40" height="6" rx="3" fill="#ffffffaa"/><circle cx="110" cy="125" r="20" fill="#fff3"/>',
  speaker: '<rect x="45" y="60" width="110" height="105" rx="40" fill="#30343b"/><rect x="65" y="90" width="70" height="36" rx="8" fill="#0d1b2a"/><text x="100" y="116" font-family="Arial" font-size="22" fill="#4fd1ff" text-anchor="middle">7:30</text><rect x="70" y="140" width="60" height="6" rx="3" fill="#555"/>',
  mug: '<rect x="50" y="70" width="80" height="95" rx="10" fill="#f6f1e9" stroke="#d8cfc0" stroke-width="3"/><path d="M130 90 q35 0 35 30 q0 30 -35 30" fill="none" stroke="#d8cfc0" stroke-width="10"/><rect x="50" y="70" width="80" height="16" fill="#3d7ea6"/>',
  backpack: '<rect x="55" y="55" width="90" height="120" rx="28" fill="#2f4858"/><rect x="70" y="110" width="60" height="50" rx="10" fill="#33658a"/><path d="M80 58 q20 -30 40 0" fill="none" stroke="#2f4858" stroke-width="8"/><rect x="95" y="118" width="10" height="4" fill="#f6ae2d"/>',
  charger: '<rect x="65" y="60" width="70" height="80" rx="12" fill="#fafafa" stroke="#ccc" stroke-width="3"/><rect x="80" y="40" width="8" height="22" fill="#999"/><rect x="112" y="40" width="8" height="22" fill="#999"/><rect x="88" y="120" width="24" height="8" rx="4" fill="#555"/><path d="M100 140 q0 30 30 40" fill="none" stroke="#ddd" stroke-width="6"/>',
  rice: '<path d="M55 60 h90 l10 110 h-110z" fill="#efe6d2" stroke="#d6c7a3" stroke-width="3"/><rect x="70" y="95" width="60" height="45" rx="4" fill="#c0392b"/><text x="100" y="125" font-family="Arial" font-size="18" fill="#fff" text-anchor="middle">5kg</text>',
  lamp: '<rect x="60" y="160" width="80" height="12" rx="6" fill="#444"/><line x1="100" y1="160" x2="80" y2="95" stroke="#555" stroke-width="8" stroke-linecap="round"/><line x1="80" y1="95" x2="125" y2="60" stroke="#555" stroke-width="8" stroke-linecap="round"/><path d="M112 50 l40 20 l-14 18 z" fill="#666"/><circle cx="140" cy="88" r="14" fill="#fff6c2" opacity=".8"/>',
};
export function productArt(key, size = 200) {
  return `<svg viewBox="0 0 200 200" width="${size}" height="${size}" role="img" aria-label="product image">${ART[key] || '<rect x="50" y="50" width="100" height="100" fill="#ddd"/>'}</svg>`;
}

// Header shared by every store page. Returns the list of demo customers.
export async function mountHeader({ customers: given } = {}) {
  const customers = given || (await api("/api/customers")).customers;
  const me = customers.find((c) => c.id === currentCustomerId()) || customers[0];
  const header = document.createElement("header");
  header.className = "az-header";
  header.innerHTML = `
    <div class="az-top">
      <a class="az-logo" href="/store/">amazon<span>.co.jp</span></a>
      <div class="az-deliver"><span>Deliver to ${escapeHtml(me.name)}</span><b>Tokyo 153-0064</b></div>
      <form class="az-search" action="/store/" method="get">
        <select aria-label="Category"><option>All</option></select>
        <input name="q" placeholder="Search Amazon.co.jp" value="${escapeHtml(new URLSearchParams(location.search).get("q") || "")}">
        <button aria-label="Search">🔍</button>
      </form>
      <label class="az-account"><span>Hello, ${escapeHtml(me.name)}</span>
        <select id="customer" aria-label="Demo customer">${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}${c.consent.marketingContact ? "" : " (no consent)"}</option>`).join("")}</select>
      </label>
      <a class="az-orders" href="/store/points.html"><span>Your</span><b>Points accounts</b></a>
      <a class="az-orders" href="/store/orders.html"><span>Returns</span><b>&amp; Orders</b></a>
      <a class="az-orders az-inbox" href="/store/inbox.html" id="inbox-link"><span>Messages <i id="inbox-count" class="hidden">0</i></span><b>Inbox</b></a>
      <a class="az-orders" href="/store/account.html"><span id="signed-in">Signed in</span><b>Your Account</b></a>
      <a class="az-orders az-signout" href="#" id="signout" title="Sign out"><span>&nbsp;</span><b>Sign out</b></a>
      <a class="az-cart" href="/store/cart.html"><span id="cart-count">0</span><b>Cart</b></a>
    </div>
    <nav class="az-sub"><a href="/store/">☰ All</a><a href="/store/?c=Electronics">Electronics</a><a href="/store/?c=Home%20%26%20Kitchen">Home &amp; Kitchen</a><a href="/store/?c=Fashion">Fashion</a><a href="/store/?c=Books">Books</a><a href="/store/?c=Food%20%26%20Beverage">Food</a><span class="az-points">Pay with Points: pay with V POINT, Recruit Points or d POINT</span></nav>`;
  document.body.prepend(header);
  const select = header.querySelector("#customer");
  select.value = me.id;
  select.addEventListener("change", () => {
    setCustomerId(select.value);
    location.reload();
  });
  updateCartCount();
  watchMessages(me);
  showSignedIn(header);
  return { customers, me };
}

// Who is signed in (Cognito, checked on the server) and the Sign out link.
async function showSignedIn(header) {
  const r = await fetch("/api/auth/me", { credentials: "same-origin" }).catch(() => null);
  if (r?.status === 401) return location.replace(`/signin.html?next=${encodeURIComponent(location.pathname + location.search)}`);
  const data = r?.ok ? await r.json() : null;
  if (data?.user) header.querySelector("#signed-in").textContent = `Signed in as ${data.user.name}`;
  if (data?.user?.phone) localStorage.setItem("recart.phone", data.user.phone); // the number ReCart calls (Your Account)
  header.querySelector("#signout").addEventListener("click", async (ev) => {
    ev.preventDefault();
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => null);
    location.replace("/signin.html");
  });
}

// ---------- ReCart messages (in-page stand-in for an SMS or app push) ----------

const SEEN_KEY = "recart.seenMessages";
function seen() {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || "[]"));
  } catch {
    return new Set();
  }
}
export function markSeen(links) {
  const s = seen();
  for (const l of links) s.add(l);
  localStorage.setItem(SEEN_KEY, JSON.stringify([...s].slice(-200)));
}

// Newest first: [{ contactId, link, text, text_en, at, status }]
export async function getMessages(customerId) {
  const { contacts } = await api(`/api/contacts?customerId=${encodeURIComponent(customerId)}`);
  return contacts
    .flatMap((c) => c.messages.map((m) => ({ ...m, contactId: c.id, status: c.status, reason: c.reason, plannedChannel: c.plannedChannel, plannedLinkChannel: c.plannedLinkChannel })))
    .sort((a, b) => b.at - a.at);
}

// The message text ends with the link; show it as a button instead.
export function messageBody(m) {
  return escapeHtml(String(m.text || "").replace(m.link, "").replace(/[:：]\s*$/, ""));
}

async function refreshInbox(me, { toast = true } = {}) {
  const messages = await getMessages(me.id);
  const s = seen();
  const unseen = messages.filter((m) => !s.has(m.link) && !["recovered", "declined", "opted_out"].includes(m.status));
  const badge = document.getElementById("inbox-count");
  if (badge) {
    badge.textContent = unseen.length;
    badge.classList.toggle("hidden", !unseen.length);
  }
  if (toast && unseen.length && !location.pathname.endsWith("/inbox.html") && !location.pathname.endsWith("/spc.html")) showToast(unseen[0]);
}

function showToast(m) {
  let box = document.getElementById("recart-toast");
  if (!box) {
    box = document.createElement("div");
    box.id = "recart-toast";
    box.className = "recart-toast";
    box.setAttribute("role", "status");
    document.body.append(box);
  }
  box.innerHTML = `<div class="rt-head"><span class="rt-app">✉ Message · ReCart</span><button class="rt-close" aria-label="Dismiss">×</button></div>
    <div class="rt-text">${messageBody(m)}</div>
    ${m.text_en ? `<div class="rt-en">${messageBody({ ...m, text: m.text_en })}</div>` : ""}
    <div class="rt-actions"><a class="az-btn" id="toast-open" href="${escapeHtml(m.link)}">Finish my order</a><a href="/store/inbox.html">Open inbox</a></div>`;
  box.classList.remove("hidden");
  box.querySelector(".rt-close").onclick = () => {
    markSeen([m.link]);
    box.classList.add("hidden");
    refreshInbox({ id: currentCustomerId() }, { toast: false });
  };
  box.querySelector("#toast-open").onclick = () => markSeen([m.link]);
}

function watchMessages(me) {
  refreshInbox(me);
  onEvents((event) => {
    if (event.type === "message.sent" && event.customerId === me.id) refreshInbox(me);
    if (event.type === "demo.reset") refreshInbox(me, { toast: false });
  });
}

// A small floating panel for demo-only controls, so the pages look like the real store.
export function demoPanel(html) {
  const wrap = document.createElement("div");
  wrap.className = "demo-fab";
  wrap.innerHTML = `<button class="demo-toggle" aria-label="Demo controls">⚙</button><div class="demo-body hidden">${html}<label>Phone for the ReCart call<input id="demo-phone" type="tel" placeholder="+91..." autocomplete="tel"></label><p class="muted">Demo store. Synthetic data only. On drop-off, the cart is saved and a CART_DROP event goes to the voice queue (allow-listed numbers only).</p></div>`;
  wrap.querySelector(".demo-toggle").addEventListener("click", () => wrap.querySelector(".demo-body").classList.toggle("hidden"));
  const phone = wrap.querySelector("#demo-phone");
  phone.value = getPhone();
  phone.addEventListener("change", () => setPhone(phone.value));
  document.body.append(wrap);
  return wrap;
}
