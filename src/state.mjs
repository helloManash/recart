import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";

// In-memory state for the demo, with an optional JSON snapshot. One process, one demo.
// The bus carries every domain event; the dashboard and simulators subscribe to it over SSE.

export class State {
  constructor({ dataFile = "", now = () => Date.now() } = {}) {
    this.dataFile = dataFile;
    this.now = now;
    this.bus = new EventEmitter();
    this.bus.setMaxListeners(100);
    this.reset({ silent: true });
    if (dataFile && existsSync(dataFile)) this.#load();
  }

  reset({ silent = false } = {}) {
    this.purchases = new Map(); // purchaseId -> purchase
    this.contacts = new Map(); // contactId -> contact
    this.links = new Map(); // token -> link
    this.orders = new Map(); // orderId -> order
    this.timeline = []; // newest last, capped
    this.simulated = { dropOffs: 0, contacted: 0, recovered: 0, gmsYen: 0, pointsYen: 0, reasons: {} };
    if (!silent) this.emit("demo.reset", {});
  }

  // While muted (batch simulation), events are not added to the timeline or broadcast.
  muted = 0;

  emit(type, payload) {
    const event = { id: randomUUID(), type, at: new Date(this.now()).toISOString(), ...payload };
    if (this.muted > 0) return event;
    this.timeline.push(event);
    if (this.timeline.length > 500) this.timeline.splice(0, this.timeline.length - 500);
    this.bus.emit("event", event);
    this.#save();
    return event;
  }

  newId(prefix) {
    return `${prefix}-${randomUUID().slice(0, 8)}`;
  }

  snapshot() {
    return {
      purchases: [...this.purchases.values()],
      contacts: [...this.contacts.values()],
      orders: [...this.orders.values()],
      timeline: this.timeline.slice(-100),
      simulated: this.simulated,
    };
  }

  #save() {
    if (!this.dataFile) return;
    const data = {
      purchases: [...this.purchases.values()],
      contacts: [...this.contacts.values()],
      links: [...this.links.values()],
      orders: [...this.orders.values()],
      timeline: this.timeline,
      simulated: this.simulated,
    };
    writeFileSync(this.dataFile, JSON.stringify(data));
  }

  #load() {
    const data = JSON.parse(readFileSync(this.dataFile, "utf8"));
    for (const p of data.purchases || []) this.purchases.set(p.id, p);
    for (const c of data.contacts || []) this.contacts.set(c.id, c);
    for (const l of data.links || []) this.links.set(l.token, l);
    for (const o of data.orders || []) this.orders.set(o.id, o);
    this.timeline = data.timeline || [];
    this.simulated = data.simulated || this.simulated;
  }
}
