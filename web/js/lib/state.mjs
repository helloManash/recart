// Browser version of src/state.mjs: the same fields, persisted to localStorage instead of memory.
// Every tab keeps one State and reloads it from storage at the start of each change (see local-api.mjs).

export function randomId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

class Bus {
  #handlers = new Set();
  on(name, fn) {
    if (name === "event") this.#handlers.add(fn);
  }
  off(name, fn) {
    this.#handlers.delete(fn);
  }
  emit(name, event) {
    if (name !== "event") return;
    for (const fn of this.#handlers) fn(event);
  }
}

const TIMELINE_CAP = 200;

export class State {
  // storage: a localStorage-like object, or null for a scratch state (the batch simulator).
  constructor({ storage = null, key = "recart.state.v1", now = () => Date.now() } = {}) {
    this.storage = storage;
    this.key = key;
    this.now = now;
    this.bus = new Bus();
    this.outbox = []; // events emitted since the last flush, for other tabs
    this.lastRaw = null;
    this.muted = 0;
    this.reset({ silent: true });
  }

  reset({ silent = false } = {}) {
    this.purchases = new Map();
    this.contacts = new Map();
    this.links = new Map();
    this.orders = new Map();
    this.timeline = [];
    this.simulated = { dropOffs: 0, contacted: 0, recovered: 0, gmsYen: 0, pointsYen: 0, reasons: {} };
    this.simMetrics = null; // aggregate of the last simulated batch (the batch itself is not stored)
    this.optedOut = new Set();
    if (!silent) this.emit("demo.reset", {});
  }

  emit(type, payload) {
    const event = { id: randomId(), type, at: new Date(this.now()).toISOString(), ...payload };
    if (this.muted > 0) return event;
    this.timeline.push(event);
    if (this.timeline.length > TIMELINE_CAP) this.timeline.splice(0, this.timeline.length - TIMELINE_CAP);
    this.outbox.push(event);
    this.bus.emit("event", event);
    return event;
  }

  newId(prefix) {
    return `${prefix}-${randomId().slice(0, 8)}`;
  }

  serialize() {
    return JSON.stringify({
      purchases: [...this.purchases.values()],
      contacts: [...this.contacts.values()],
      links: [...this.links.values()],
      orders: [...this.orders.values()],
      timeline: this.timeline,
      simulated: this.simulated,
      simMetrics: this.simMetrics,
      optedOut: [...this.optedOut],
    });
  }

  load() {
    if (!this.storage) return;
    const raw = this.storage.getItem(this.key);
    if (raw === this.lastRaw) return;
    this.reset({ silent: true });
    this.lastRaw = raw;
    if (!raw) return;
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    for (const p of data.purchases || []) this.purchases.set(p.id, p);
    for (const c of data.contacts || []) this.contacts.set(c.id, c);
    for (const l of data.links || []) this.links.set(l.token, l);
    for (const o of data.orders || []) this.orders.set(o.id, o);
    this.timeline = data.timeline || [];
    this.simulated = data.simulated || this.simulated;
    this.simMetrics = data.simMetrics || null;
    this.optedOut = new Set(data.optedOut || []);
  }

  // Writes only when something changed, so idle tabs don't wake each other up.
  save() {
    if (!this.storage) return false;
    const raw = this.serialize();
    if (raw === this.lastRaw) return false;
    this.storage.setItem(this.key, raw);
    this.lastRaw = raw;
    return true;
  }
}
