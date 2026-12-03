// Shared helpers for the static ReCart pages. The "server" runs in this tab (local-api.mjs):
// api() calls it directly, state lives in localStorage, and other tabs hear about changes through a
// BroadcastChannel (plus the storage event as a fallback).

import { createLocalApi } from "/js/local-api.mjs";
import { syncEvent } from "/js/server-sync.js";

const STATE_KEY = "recart.state.v1";
const channel = "BroadcastChannel" in window ? new BroadcastChannel("recart") : null;
const listeners = new Set();

function deliver(event) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (error) {
      console.error(error);
    }
  }
}

const local = createLocalApi({
  storage: window.localStorage,
  locks: navigator.locks || null,
  onFlush: (events) => {
    for (const event of events) {
      channel?.postMessage(event);
      deliver(event);
      syncEvent(api, event).catch((error) => console.warn(error));
    }
  },
});

channel?.addEventListener("message", (message) => deliver(message.data));
window.addEventListener("storage", (event) => {
  if (event.key === STATE_KEY || event.key === null) deliver({ type: "sync" });
});

export async function api(path, body) {
  return local.call(path, body);
}

// For pagehide on checkout: writes synchronously, no lock.
export function exitCheckout(purchaseId, how) {
  local.exitSync(purchaseId, how);
}

export function yen(amount) {
  return `¥${Math.round(amount || 0).toLocaleString("en-US")}`;
}

// Live events from this tab and every other ReCart tab. A "hello" with the recent timeline comes first.
// "sync" means storage changed without an event (e.g. a heartbeat); re-read if needed.
export function onEvents(handler) {
  listeners.add(handler);
  queueMicrotask(() => handler({ type: "hello", timeline: local.timeline() }));
  return () => listeners.delete(handler);
}

// Drop-off timer: any open ReCart tab checks every second whether a shopper who left checkout has
// been gone long enough (20 s) to count as abandoned, and runs the contact flow. A Web Lock makes
// sure only one tab acts on each drop-off.
setInterval(() => {
  local.sweep().catch((error) => console.error(error));
}, 1000);

const KEY = "recart.customerId";
export function currentCustomerId() {
  return new URLSearchParams(location.search).get("customer") || localStorage.getItem(KEY) || "demo-hanako";
}
export function setCustomerId(id) {
  localStorage.setItem(KEY, id);
  window.dispatchEvent(new CustomEvent("recart-customer", { detail: id }));
}
window.addEventListener("storage", (event) => {
  if (event.key === KEY) window.dispatchEvent(new CustomEvent("recart-customer", { detail: event.newValue }));
});

export async function fillCustomerSelect(select) {
  const { customers } = await api("/api/customers");
  select.innerHTML = customers
    .map((c) => {
      const pts = c.points.map((p) => `${p.programName.en} ${p.balance.toLocaleString("en-US")}`).join(", ");
      const consent = c.consent.marketingContact ? "" : " · no consent";
      return `<option value="${c.id}">${escapeHtml(c.name)} (${c.language.toUpperCase()}) · ${escapeHtml(pts)}${consent}</option>`;
    })
    .join("");
  select.value = currentCustomerId();
  select.addEventListener("change", () => setCustomerId(select.value));
  window.addEventListener("recart-customer", (e) => {
    if (select.value !== e.detail) select.value = e.detail;
  });
  return customers;
}

export function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
