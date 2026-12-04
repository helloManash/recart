// Browser check of the drop-off rules on the STATIC site (web/), headless Firefox over WebDriver BiDi, like
// e2e-web.mjs (same loopback server). Not part of `npm test`. Usage: node test/e2e-dropoff.mjs
// Rules: 10 s after the checkout tab closes, or checkout -> home page or cart, it counts as a drop-off.
// Any other store page pauses it; going on to home/cart starts it again; back on checkout cancels it.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WEB = join(ROOT, "web");
const SHOTS = process.argv[2] || join(tmpdir(), "recart-e2e-web");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const HEADERS = Object.fromEntries(JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8")).headers[0].headers.map((h) => [h.key, h.value]));

// Minimal static server, loopback only, like Vercel would serve web/.
const server = createServer(async (req, res) => {
  let rel = decodeURIComponent(new URL(req.url, "http://local").pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = normalize(join(WEB, rel));
  try {
    if (!file.startsWith(WEB + sep) || !(await stat(file)).isFile()) throw new Error();
    res.writeHead(200, { ...HEADERS, "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, HEADERS);
    res.end("Not found");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const PORT = 9223;
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const profile = mkdtempSync(join(tmpdir(), "recart-ff-"));
const firefox = spawn("firefox", ["--headless", "--no-remote", "--profile", profile, `--remote-debugging-port=${PORT}`, "--window-size=1280,900"], { stdio: "ignore" });

let ws;
let nextId = 1;
const pending = new Map();
function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
}

async function connect() {
  for (let i = 0; i < 60; i += 1) {
    try {
      ws = new WebSocket(`ws://127.0.0.1:${PORT}/session`);
      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
      });
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.type === "error") p.reject(new Error(`${p.method}: ${msg.error} ${msg.message}`));
          else p.resolve(msg.result);
        }
      };
      return;
    } catch {
      await sleep(500);
    }
  }
  throw new Error("Could not connect to Firefox BiDi");
}

async function evaluate(context, expression) {
  const result = await send("script.evaluate", { expression, target: { context }, awaitPromise: true, resultOwnership: "none" });
  if (result.type === "exception") throw new Error(`JS error: ${result.exceptionDetails?.text}`);
  return result.result?.value;
}

async function waitFor(context, expression, label, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await evaluate(context, `Boolean(${expression})`)) return;
    } catch {
      /* page may be navigating */
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function shot(context, name) {
  const { data } = await send("browsingContext.captureScreenshot", { context });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}

async function shotFull(context, name) {
  const { data } = await send("browsingContext.captureScreenshot", { context, origin: "document" });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}

async function newTab(url) {
  const { context } = await send("browsingContext.create", { type: "tab" });
  await send("browsingContext.navigate", { context, url, wait: "complete" });
  return context;
}

async function main() {
  await connect();
  await send("session.new", { capabilities: {} });
  const errors = [];
  await send("session.subscribe", { events: ["log.entryAdded"] });
  const onLog = ws.onmessage;
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.method === "log.entryAdded" && msg.params.level === "error") errors.push(msg.params.text);
    onLog(m);
  };
  const go = (context, path) => send("browsingContext.navigate", { context, url: `${BASE}${path}`, wait: "complete" });
  const status = (context, id) => evaluate(context, `(async () => (await (await import('/js/common.js')).api('/api/purchases/${id}')).purchase.status)()`);
  async function expectStatus(context, id, want, label) {
    const got = await status(context, id);
    if (got !== want) throw new Error(`${label}: expected ${want}, got ${got}`);
    console.log(`ok  ${label}: ${got}`);
  }
  async function checkout(context) {
    await evaluate(context, `localStorage.setItem('recart.cart', JSON.stringify([{ asin: 'B0DEMO0001', quantity: 1 }])); true`);
    await go(context, "/store/cart.html");
    await waitFor(context, `!document.getElementById('checkout').disabled`, "cart");
    await evaluate(context, `document.getElementById('checkout').click()`);
    await waitFor(context, `location.pathname === '/store/spc.html' && document.getElementById('use-partner-points') && document.getElementById('status')?.textContent === 'active'`, "SPC page");
    await sleep(500);
    return evaluate(context, `new URLSearchParams(location.search).get('purchase')`);
  }

  const watcher = await newTab(`${BASE}/store/orders.html`); // a second tab, so someone sweeps after a tab closes
  await evaluate(watcher, `localStorage.clear(); localStorage.setItem('recart.customerId','demo-hanako'); true`);
  let tab = await newTab(`${BASE}/store/`);

  let id = await checkout(tab);
  await go(tab, "/store/points.html");
  await sleep(12_000);
  await expectStatus(watcher, id, "active", "checkout -> points page, 12 s: paused");
  await go(tab, "/store/");
  await sleep(11_500);
  await expectStatus(watcher, id, "abandoned", "then -> home page, 11.5 s: drop-off");

  id = await checkout(tab);
  await evaluate(tab, `document.getElementById('cart-link').click()`);
  await waitFor(tab, `location.pathname === '/store/cart.html'`, "cart page");
  await sleep(11_500);
  await expectStatus(watcher, id, "abandoned", "checkout -> cart, 11.5 s: drop-off");

  id = await checkout(tab);
  await go(tab, "/store/");
  await sleep(3_000);
  await go(tab, `/store/spc.html?purchase=${id}`);
  await waitFor(tab, `document.getElementById('status')?.textContent === 'active'`, "back on SPC");
  await sleep(11_000);
  await expectStatus(watcher, id, "active", "checkout -> home -> back to checkout within 3 s: cancelled");

  // Closing a tab: headless Firefox's scripted close (browsingContext.close) skips the page's own pagehide
  // code, so fire the pagehide a real close sends first, then close.
  const closeTab = async (context) => {
    await evaluate(context, `dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })); true`);
    await send("browsingContext.close", { context });
  };
  id = await checkout(tab);
  await closeTab(tab);
  await sleep(11_500);
  await expectStatus(watcher, id, "abandoned", "checkout tab closed, 11.5 s: drop-off");

  tab = await newTab(`${BASE}/store/`);
  id = await checkout(tab);
  await go(tab, `/store/product.html?asin=B0DEMO0001`);
  await sleep(2_000);
  await expectStatus(watcher, id, "active", "checkout -> product page: paused");
  await closeTab(tab);
  await sleep(11_500);
  await expectStatus(watcher, id, "abandoned", "then tab closed, 11.5 s: drop-off");

  if (errors.length) throw new Error(`Console errors: ${errors.join(" | ")}`);
  console.log("OK. Drop-off rules hold in the browser.");
}

main()
  .catch((error) => {
    console.error("E2E FAILED:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { ws?.close(); } catch {}
    firefox.kill("SIGTERM");
    server.close();
    server.closeAllConnections?.();
    setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch {} }, 1500).unref();
  });
