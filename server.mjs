// ReCart demo server. Plain Node, no dependencies.
// Binds to 127.0.0.1 by default (see src/config.mjs). There is no login: it is a single-user demo on
// loopback. Reach it from a laptop with:  ssh -L 7420:127.0.0.1:7420 <dev-desktop>

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "./src/config.mjs";
import { State } from "./src/state.mjs";
import { DropOffDetector } from "./src/detector.mjs";
import { Orchestrator } from "./src/orchestrator.mjs";
import { ReCartAgent } from "./src/agent.mjs";
import { Bedrock } from "./src/llm/bedrock.mjs";
import { Polly } from "./src/channels/polly.mjs";
import { computeMetrics } from "./src/metrics.mjs";
import { simulateBatch, DEFAULT_ASSUMPTIONS } from "./src/simulator.mjs";
import { CATALOG, CUSTOMERS, PROGRAMS, findCustomer, clearSimulatedCustomers } from "./src/fixtures.mjs";
import { priceCart, bestPointsOffer, usableYen } from "./src/points.mjs";

const PUBLIC_DIR = join(fileURLToPath(new URL(".", import.meta.url)), "public");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon" };
const MAX_BODY = 64 * 1024;

export function createApp(cfg = config) {
  const state = new State({ dataFile: cfg.dataFile });
  const bedrock = new Bedrock(cfg);
  const polly = new Polly(cfg);
  const agent = new ReCartAgent({ bedrock, config: cfg });
  let orchestrator; // set below; the detector calls into it
  const detector = new DropOffDetector({ state, config: cfg, onAbandoned: (purchase) => orchestrator.onAbandoned(purchase) });
  orchestrator = new Orchestrator({ state, config: cfg, agent, detector });
  const sseClients = new Set();

  state.bus.on("event", (event) => {
    const data = `event: recart\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) res.write(data);
  });

  function json(res, status, body) {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  }

  function fail(res, error) {
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    json(res, status, { error: error.message || "Server error" });
  }

  // Browsers may only call the API from this server's own pages or from a Chrome extension.
  // There is deliberately no CORS header, so other sites can't read responses either.
  function allowedCaller(req) {
    const site = req.headers["sec-fetch-site"];
    const origin = req.headers.origin;
    if (origin) {
      if (origin === `http://${req.headers.host}`) return true;
      if (cfg.allowedOrigins?.includes(origin)) return true;
      if (origin.startsWith("chrome-extension://")) {
        return !cfg.allowedExtensionId || origin === `chrome-extension://${cfg.allowedExtensionId}`;
      }
      return false;
    }
    return !site || site === "same-origin" || site === "none";
  }

  async function readBody(req) {
    const type = String(req.headers["content-type"] || "");
    if (!type.startsWith("application/json")) throw Object.assign(new Error("Content-Type must be application/json"), { status: 415 });
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw Object.assign(new Error("Body too large"), { status: 413 });
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw Object.assign(new Error("Invalid JSON"), { status: 400 });
    }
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

  async function serveStatic(req, res, pathname) {
    let rel = pathname === "/" ? "/index.html" : pathname;
    if (rel.endsWith("/")) rel += "index.html";
    const filePath = normalize(join(PUBLIC_DIR, rel));
    if (!filePath.startsWith(PUBLIC_DIR + sep)) return json(res, 404, { error: "Not found" });
    try {
      const info = await stat(filePath);
      if (!info.isFile()) return json(res, 404, { error: "Not found" });
      const body = await readFile(filePath);
      res.writeHead(200, { "content-type": MIME[extname(filePath)] || "application/octet-stream", "cache-control": "no-cache", "x-content-type-options": "nosniff" });
      res.end(body);
    } catch {
      json(res, 404, { error: "Not found" });
    }
  }

  const routes = [];
  const route = (method, pattern, handler) => routes.push({ method, pattern: new RegExp(`^${pattern}$`), handler });

  route("GET", "/api/status", async (req, res) => {
    const llm = await bedrock.available();
    json(res, 200, {
      llm: { enabled: llm, mode: bedrock.status.mode, model: cfg.bedrockModelId, fastModel: cfg.bedrockFastModelId, region: cfg.awsRegion, calls: bedrock.status.calls, failures: bedrock.status.failures, lastError: bedrock.status.lastError },
      polly: { enabled: cfg.pollyEnabled && llm, lastError: polly.lastError },
      detection: { abandonAfterSeconds: cfg.abandonAfterSeconds, heartbeatTimeoutSeconds: cfg.heartbeatTimeoutSeconds },
      guardrails: { minSavingsYen: cfg.minSavingsYen, contactCapPerDays: cfg.contactCapPerDays, quietHours: `${cfg.quietHoursStart}:00-${cfg.quietHoursEnd}:00`, ignoreQuietHours: cfg.ignoreQuietHours },
      links: { mode: cfg.linkMode, externalBase: cfg.externalBase || null },
    });
  });

  route("GET", "/api/catalog", (req, res) => json(res, 200, { products: CATALOG, programs: PROGRAMS }));
  route("GET", "/api/customers", (req, res) => json(res, 200, { customers: CUSTOMERS.map((c) => customerView(c)) }));

  route("POST", "/api/cart/checkout", async (req, res) => {
    const body = await readBody(req);
    const customer = findCustomer(body.customerId);
    if (!customer) throw Object.assign(new Error("Unknown customer"), { status: 400 });
    const pricing = priceCart(body.items || []);
    if (!pricing.lines.length) throw Object.assign(new Error("Cart is empty"), { status: 400 });
    const purchase = detector.view({ customerId: customer.id, source: "demo", pricing, items: pricing.lines });
    json(res, 200, { purchaseId: purchase.id });
  });

  route("GET", "/api/purchases/([\\w-]+)", (req, res, [id]) => {
    const purchase = state.purchases.get(id);
    if (!purchase) throw Object.assign(new Error("Unknown purchase"), { status: 404 });
    const customer = findCustomer(purchase.customerId);
    const totalYen = purchase.pricing?.totalYen ?? 0;
    json(res, 200, { purchase, customer: customer ? customerView(customer, totalYen) : null, bestOffer: customer ? bestPointsOffer(customer, totalYen) : null });
  });

  route("POST", "/api/spc/view", async (req, res) => {
    const { purchaseId } = await readBody(req);
    const purchase = state.purchases.get(purchaseId);
    if (!purchase) throw Object.assign(new Error("Unknown purchase"), { status: 404 });
    detector.view({ purchaseId, customerId: purchase.customerId });
    json(res, 200, { status: purchase.status });
  });
  route("POST", "/api/spc/heartbeat", async (req, res) => {
    const { purchaseId } = await readBody(req);
    const purchase = detector.heartbeat(purchaseId);
    json(res, 200, { status: purchase?.status || "unknown" });
  });
  route("POST", "/api/spc/exit", async (req, res) => {
    const { purchaseId, how } = await readBody(req);
    const purchase = detector.exit(purchaseId, how || "pagehide");
    json(res, 200, { status: purchase?.status || "unknown" });
  });
  route("POST", "/api/orders", async (req, res) => {
    const { purchaseId, pointsProgram } = await readBody(req);
    json(res, 200, { order: orchestrator.placeOrder({ purchaseId, pointsProgram }) });
  });

  // Events from the Chrome extension watching a real Checkout SPC page (devo / gamma / pre-prod).
  // The extension never sends customer data: only the host, the purchase id from the URL, a total
  // read from the page, and the synthetic demo customer chosen in the extension options.
  route("POST", "/api/extension/event", async (req, res) => {
    const body = await readBody(req);
    const customer = findCustomer(body.customerId);
    if (!customer) throw Object.assign(new Error("Pick a demo customer in the extension options"), { status: 400 });
    const host = String(body.host || "").slice(0, 200);
    const externalPurchaseId = String(body.externalPurchaseId || "").replace(/[^\w-]/g, "").slice(0, 80);
    if (!host || !externalPurchaseId) throw Object.assign(new Error("host and externalPurchaseId are required"), { status: 400 });
    const purchaseId = `ext-${externalPurchaseId}`.slice(0, 90);
    const totalYen = Number.isFinite(Number(body.totalYen)) && Number(body.totalYen) > 0 ? Math.round(Number(body.totalYen)) : null;
    let purchase = state.purchases.get(purchaseId);
    switch (body.type) {
      case "spc_view":
        purchase = detector.view({
          purchaseId,
          customerId: customer.id,
          source: "extension",
          pricing: totalYen ? { totalYen, subtotalYen: totalYen, shippingYen: 0, lines: [] } : purchase?.pricing || { totalYen: 0, lines: [] },
          external: { host, purchaseId: externalPurchaseId },
        });
        break;
      case "spc_heartbeat":
        purchase = detector.heartbeat(purchaseId);
        break;
      case "spc_exit":
        purchase = detector.exit(purchaseId, "extension-pagehide");
        break;
      case "order_placed":
        if (purchase) orchestrator.placeOrder({ purchaseId, pointsProgram: body.pointsProgram || "" });
        break;
      default:
        throw Object.assign(new Error("Unknown event type"), { status: 400 });
    }
    json(res, 200, { purchaseId, status: purchase?.status || "unknown" });
  });

  route("GET", "/api/contacts", (req, res, _m, url) => {
    const customerId = url.searchParams.get("customerId");
    const list = [...state.contacts.values()].filter((c) => !c.simulated && (!customerId || c.customerId === customerId));
    json(res, 200, { contacts: list.slice(-50) });
  });
  route("GET", "/api/contacts/([\\w-]+)", (req, res, [id]) => json(res, 200, { contact: orchestrator.get(id) }));
  route("POST", "/api/contacts/([\\w-]+)/answer", (req, res, [id]) => json(res, 200, { contact: orchestrator.answerCall(id) }));
  route("POST", "/api/contacts/([\\w-]+)/missed", (req, res, [id]) => json(res, 200, { contact: orchestrator.missedCall(id) }));
  route("POST", "/api/contacts/([\\w-]+)/hangup", (req, res, [id]) => json(res, 200, { contact: orchestrator.hangUp(id) }));
  route("POST", "/api/contacts/([\\w-]+)/say", async (req, res, [id]) => {
    const { text } = await readBody(req);
    const { contact, result } = await orchestrator.customerSays(id, text);
    json(res, 200, { contact, result });
  });
  route("POST", "/api/contacts/([\\w-]+)/alexa", async (req, res, [id]) => {
    const { action } = await readBody(req);
    json(res, 200, { contact: orchestrator.alexaAction(id, action === "finish" ? "finish" : "dismiss") });
  });
  route("POST", "/api/contacts/([\\w-]+)/survey", async (req, res, [id]) => {
    const { category, summary } = await readBody(req);
    json(res, 200, { contact: orchestrator.recordSurvey(id, String(category || "other"), String(summary || "").slice(0, 300)) });
  });

  route("GET", "/r/([\\w-]+)", (req, res, [token]) => {
    try {
      const { url } = orchestrator.openLink(token);
      res.writeHead(302, { location: url, "cache-control": "no-store" });
      res.end();
    } catch (error) {
      res.writeHead(error.status || 400, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><meta charset="utf-8"><title>ReCart</title><p style="font-family:sans-serif">${error.status === 410 ? "This link has expired." : "This link is not valid."} <a href="/store/">Go to the store</a></p>`);
    }
  });

  route("GET", "/api/tts", async (req, res, _m, url) => {
    const text = (url.searchParams.get("text") || "").slice(0, 1500);
    const lang = url.searchParams.get("lang") === "ja" ? "ja" : "en";
    if (!text) throw Object.assign(new Error("text is required"), { status: 400 });
    const audio = await polly.synthesize(text, lang);
    if (!audio) {
      res.writeHead(204, { "cache-control": "no-store" });
      return res.end();
    }
    res.writeHead(200, { "content-type": "audio/mpeg", "cache-control": "private, max-age=3600" });
    res.end(audio);
  });

  route("GET", "/api/metrics", (req, res) => json(res, 200, { ...computeMetrics(state), assumptions: DEFAULT_ASSUMPTIONS }));
  route("POST", "/api/insights", async (req, res) => {
    const { reasons } = computeMetrics(state);
    json(res, 200, await agent.summariseReasons(reasons));
  });

  route("GET", "/api/timeline", (req, res) => json(res, 200, { timeline: state.timeline.slice(-100) }));

  route("POST", "/api/demo/reset", async (req, res) => {
    await readBody(req);
    clearSimulatedCustomers();
    state.reset();
    json(res, 200, { ok: true });
  });
  route("POST", "/api/demo/simulate", async (req, res) => {
    const body = await readBody(req);
    const count = Math.max(1, Math.min(2000, Math.floor(Number(body.count) || 200)));
    const seed = Math.floor(Number(body.seed) || 42);
    json(res, 200, await simulateBatch({ state, config: cfg, detector, count, seed, assumptions: body.assumptions || {} }));
  });
  // Skip the waiting window in a live demo: treat the purchase as abandoned now.
  route("POST", "/api/demo/abandon-now", async (req, res) => {
    const { purchaseId } = await readBody(req);
    const purchase = state.purchases.get(purchaseId);
    if (!purchase) throw Object.assign(new Error("Unknown purchase"), { status: 404 });
    if (purchase.status === "active") detector.exit(purchaseId, "demo-button");
    if (purchase.status === "exited") purchase.exitedAt = state.now() - cfg.abandonAfterSeconds * 1000;
    detector.sweep();
    json(res, 200, { status: purchase.status });
  });

  route("GET", "/api/events", (req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(`event: hello\ndata: ${JSON.stringify({ timeline: state.timeline.slice(-50) })}\n\n`);
    sseClients.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    const pathname = url.pathname;
    try {
      const isApi = pathname.startsWith("/api/") || pathname.startsWith("/r/");
      if (isApi && !allowedCaller(req)) return json(res, 403, { error: "Calls are only accepted from ReCart pages or the ReCart extension." });
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const match = pathname.match(r.pattern);
        if (match) return await r.handler(req, res, match.slice(1), url);
      }
      if (isApi) return json(res, 404, { error: "Not found" });
      if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "Method not allowed" });
      return await serveStatic(req, res, pathname);
    } catch (error) {
      if (!res.headersSent) fail(res, error);
      else res.end();
    }
  });

  return { server, state, detector, orchestrator, agent, bedrock, polly };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1]);
if (isMain) {
  const app = createApp(config);
  app.detector.start(1000);
  app.server.listen(config.port, config.host, async () => {
    const llm = await app.bedrock.available();
    console.log(`ReCart running at http://${config.host}:${config.port}/  (LLM: ${app.bedrock.status.mode}${llm ? `, model ${config.bedrockModelId}` : ""})`);
    if (config.host !== "127.0.0.1" && config.host !== "localhost" && config.host !== "::1") {
      console.warn(`WARNING: listening on ${config.host}. This demo has no login; keep it on 127.0.0.1 and use an SSH port forward.`);
    }
  });
}
