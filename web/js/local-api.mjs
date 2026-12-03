// The ReCart "server", running in the browser. Same routes as server.mjs (/api/...), backed by
// localStorage. Tabs share state through storage; a Web Lock serialises changes so two open tabs
// never both act on the same drop-off. No network calls of any kind.

import { State } from "./lib/state.mjs";
import { DropOffDetector } from "./lib/detector.mjs";
import { Orchestrator } from "./lib/orchestrator.mjs";
import { ReCartAgent } from "./lib/agent.mjs";
import { computeMetrics } from "./lib/metrics.mjs";
import { simulateBatch, DEFAULT_ASSUMPTIONS } from "./lib/simulator.mjs";
import { CATALOG, CUSTOMERS, PROGRAMS, findCustomer, clearSimulatedCustomers } from "./lib/fixtures.mjs";
import { priceCart, bestPointsOffer, usableYen } from "./lib/points.mjs";

export const WEB_CONFIG = Object.freeze({
  abandonAfterSeconds: 20,
  heartbeatTimeoutSeconds: 15,
  minSavingsYen: 100,
  contactCapPerDays: 7,
  quietHoursStart: 21,
  quietHoursEnd: 9,
  ignoreQuietHours: true, // a hackathon audience opens this at any hour
  linkTtlHours: 24,
  linkMode: "local",
  llmMode: "template",
  inAppMessages: true,
});

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

function customerView(customer, totalYen = 0) {
  return {
    id: customer.id,
    name: customer.name,
    language: customer.language,
    hasAlexaDevice: customer.hasAlexaDevice,
    preferredChannel: customer.preferredChannel,
    consent: customer.consent,
    points: customer.points.map((p) => ({ ...p, programName: PROGRAMS[p.program].name, color: PROGRAMS[p.program].color, usableYen: usableYen(p, totalYen) })),
  };
}

// storage: localStorage-like. locks: navigator.locks or null. onFlush(events): called after a change
// is saved, with the events it produced (the page passes them to other tabs).
export function createLocalApi({ storage, locks = null, now = () => Date.now(), config = WEB_CONFIG, onFlush = () => {} } = {}) {
  const state = new State({ storage, now });
  const agent = new ReCartAgent({ bedrock: null, config });
  let pending = [];
  let orchestrator;
  const detector = new DropOffDetector({
    state,
    config,
    onAbandoned: (purchase) => {
      const p = orchestrator.onAbandoned(purchase);
      pending.push(p);
      return p;
    },
  });
  orchestrator = new Orchestrator({ state, config, agent, detector });

  function flush() {
    state.save();
    const events = state.outbox;
    state.outbox = [];
    if (events.length) onFlush(events);
  }

  // Load, change, save, broadcast. Held under a lock so tabs take turns.
  async function transact(fn) {
    const run = async () => {
      state.load();
      state.outbox = [];
      try {
        const result = await fn();
        if (pending.length) await Promise.all(pending.splice(0));
        return result;
      } finally {
        pending = [];
        flush();
      }
    };
    return locks ? locks.request("recart-state", run) : run();
  }

  // For pagehide: there may be no time for an async lock, so write straight away.
  function exitSync(purchaseId, how) {
    state.load();
    state.outbox = [];
    detector.exit(purchaseId, how);
    flush();
  }

  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, pattern: new RegExp(`^${pattern}$`), handler });

  route("GET", "/api/status", () => ({
    llm: { enabled: false, mode: "template", model: null },
    polly: { enabled: false },
    detection: { abandonAfterSeconds: config.abandonAfterSeconds, heartbeatTimeoutSeconds: config.heartbeatTimeoutSeconds },
    guardrails: { minSavingsYen: config.minSavingsYen, contactCapPerDays: config.contactCapPerDays, quietHours: `${config.quietHoursStart}:00-${config.quietHoursEnd}:00`, ignoreQuietHours: config.ignoreQuietHours },
    links: { mode: "local" },
    static: true,
  }));
  route("GET", "/api/catalog", () => ({ products: CATALOG, programs: PROGRAMS }));
  route("GET", "/api/customers", () => ({ customers: CUSTOMERS.map((c) => customerView(c)) }));

  route("POST", "/api/cart/checkout", (body) => {
    const customer = findCustomer(body.customerId);
    if (!customer) throw fail(400, "Unknown customer");
    const pricing = priceCart(body.items || []);
    if (!pricing.lines.length) throw fail(400, "Cart is empty");
    const purchase = detector.view({ customerId: customer.id, source: "demo", pricing, items: pricing.lines });
    return { purchaseId: purchase.id };
  });
  route("GET", "/api/purchases/([\\w-]+)", (_b, [id]) => {
    const purchase = state.purchases.get(id);
    if (!purchase) throw fail(404, "Unknown purchase");
    const customer = findCustomer(purchase.customerId);
    const totalYen = purchase.pricing?.totalYen ?? 0;
    return { purchase, customer: customer ? customerView(customer, totalYen) : null, bestOffer: customer ? bestPointsOffer(customer, totalYen) : null };
  });
  // SPC quantity change: reprice the purchase with the new items.
  route("POST", "/api/purchases/([\\w-]+)/items", ({ items }, [id]) => {
    const purchase = state.purchases.get(id);
    if (!purchase) throw fail(404, "Unknown purchase");
    if (purchase.status === "placed") throw fail(409, "Order already placed");
    const pricing = priceCart((items || []).filter((i) => i.quantity > 0));
    if (!pricing.lines.length) throw fail(400, "Cart is empty");
    purchase.pricing = pricing;
    purchase.items = pricing.lines;
    return { purchase };
  });
  route("POST", "/api/spc/view", ({ purchaseId }) => {
    const purchase = state.purchases.get(purchaseId);
    if (!purchase) throw fail(404, "Unknown purchase");
    detector.view({ purchaseId, customerId: purchase.customerId });
    return { status: purchase.status };
  });
  route("POST", "/api/spc/heartbeat", ({ purchaseId }) => ({ status: detector.heartbeat(purchaseId)?.status || "unknown" }));
  route("POST", "/api/spc/exit", ({ purchaseId, how }) => ({ status: detector.exit(purchaseId, how || "pagehide")?.status || "unknown" }));
  route("POST", "/api/orders", ({ purchaseId, pointsProgram, pointsYen }) => ({ order: orchestrator.placeOrder({ purchaseId, pointsProgram, pointsYen: pointsYen ?? null }) }));

  route("GET", "/api/contacts", (_b, _m, url) => {
    const customerId = url.searchParams.get("customerId");
    const list = [...state.contacts.values()].filter((c) => !c.simulated && (!customerId || c.customerId === customerId));
    return { contacts: list.slice(-50) };
  });
  route("GET", "/api/contacts/([\\w-]+)", (_b, [id]) => ({ contact: orchestrator.get(id) }));
  route("POST", "/api/contacts/([\\w-]+)/survey", ({ category, summary }, [id]) => ({ contact: orchestrator.recordSurvey(id, String(category || "other"), String(summary || "").slice(0, 300)) }));
  route("POST", "/api/link/open", ({ token }) => orchestrator.openLink(String(token || "")));

  route("GET", "/api/metrics", () => {
    const m = computeMetrics(state);
    if (state.simMetrics) {
      m.simulated = state.simMetrics.funnel;
      m.reasons = [...m.reasons, ...state.simMetrics.reasons];
    }
    return { ...m, assumptions: DEFAULT_ASSUMPTIONS };
  });
  route("POST", "/api/insights", () => {
    const { reasons } = computeMetrics(state);
    return agent.summariseReasons([...reasons, ...(state.simMetrics?.reasons || [])]);
  });
  route("GET", "/api/timeline", () => ({ timeline: state.timeline.slice(-100) }));

  route("POST", "/api/demo/reset", () => {
    clearSimulatedCustomers();
    state.reset();
    return { ok: true };
  });
  // The batch runs on a scratch state; only its funnel totals are kept, so storage stays small.
  route("POST", "/api/demo/simulate", async (body) => {
    const count = Math.max(1, Math.min(2000, Math.floor(Number(body.count) || 200)));
    const seed = Math.floor(Number(body.seed) || 42);
    const scratch = new State({ now });
    const simConfig = { ...config, inAppMessages: false };
    const simDetector = new DropOffDetector({ state: scratch, config: simConfig });
    let result;
    try {
      result = await simulateBatch({ state: scratch, config: simConfig, detector: simDetector, count, seed, assumptions: body.assumptions || {} });
    } finally {
      clearSimulatedCustomers();
    }
    const m = computeMetrics(scratch);
    state.simMetrics = { funnel: m.simulated, reasons: m.reasons.map((r) => ({ category: r.category, simulated: true })), count, seed };
    state.emit("sim.completed", { count, seed, contacts: result.contacts });
    return result;
  });
  route("POST", "/api/demo/abandon-now", ({ purchaseId }) => {
    const purchase = state.purchases.get(purchaseId);
    if (!purchase) throw fail(404, "Unknown purchase");
    if (purchase.status === "active") detector.exit(purchaseId, "demo-button");
    if (purchase.status === "exited") purchase.exitedAt = state.now() - config.abandonAfterSeconds * 1000;
    detector.sweep();
    return { status: purchase.status };
  });

  async function call(path, body) {
    const url = new URL(path, "http://local");
    const method = body === undefined ? "GET" : "POST";
    for (const r of routes) {
      if (r.method !== method) continue;
      const match = url.pathname.match(r.pattern);
      if (match) return transact(() => r.handler(body || {}, match.slice(1), url));
    }
    throw fail(404, "Not found");
  }

  return {
    state,
    config,
    call,
    exitSync,
    sweep: () => transact(() => detector.sweep()),
    timeline: () => {
      state.load();
      return state.timeline.slice(-50);
    },
  };
}
