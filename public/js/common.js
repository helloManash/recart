// Shared helpers for the ReCart demo pages.

export async function api(path, body) {
  const options = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

export function yen(amount) {
  return `¥${Math.round(amount || 0).toLocaleString("en-US")}`;
}

export function onEvents(handler) {
  let source;
  const connect = () => {
    source = new EventSource("/api/events");
    source.addEventListener("recart", (message) => handler(JSON.parse(message.data)));
    source.addEventListener("hello", (message) => handler({ type: "hello", ...JSON.parse(message.data) }));
    source.onerror = () => {
      source.close();
      setTimeout(connect, 2000);
    };
  };
  connect();
  return () => source?.close();
}

// The demo customer is shared by all pages (and the stage view) through localStorage.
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
      return `<option value="${c.id}">${c.name} (${c.language.toUpperCase()}) · ${pts}${consent}</option>`;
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

const ICONS = { bottle: "🧴", earbuds: "🎧", sponge: "🧽", tea: "🍵", shoes: "👟", book: "📕" };
export function productIcon(key) {
  return ICONS[key] || "📦";
}

// Speak text: Polly through the server if available, otherwise the browser's own voices.
let currentAudio = null;
export async function speak(text, lang = "en") {
  stopSpeaking();
  try {
    const response = await fetch(`/api/tts?lang=${lang}&text=${encodeURIComponent(text)}`);
    if (response.status === 200) {
      const blob = await response.blob();
      currentAudio = new Audio(URL.createObjectURL(blob));
      await currentAudio.play();
      await new Promise((resolve) => currentAudio.addEventListener("ended", resolve, { once: true }));
      return "polly";
    }
  } catch {
    /* fall back below */
  }
  if (!("speechSynthesis" in window)) return "none";
  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang === "ja" ? "ja-JP" : "en-US";
    const voice = speechSynthesis.getVoices().find((v) => v.lang.startsWith(utterance.lang.slice(0, 2)));
    if (voice) utterance.voice = voice;
    utterance.rate = lang === "ja" ? 1.05 : 1;
    utterance.onend = () => resolve("browser");
    utterance.onerror = () => resolve("browser");
    speechSynthesis.speak(utterance);
  });
}
export function stopSpeaking() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  if ("speechSynthesis" in window) speechSynthesis.cancel();
}
