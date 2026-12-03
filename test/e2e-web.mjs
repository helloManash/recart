// Browser end-to-end check of the STATIC site (web/), driving headless Firefox over WebDriver BiDi.
// Not part of `npm test` (needs Firefox). It serves web/ itself on 127.0.0.1 (random port, with the
// headers from vercel.json) and stops it at the end. Usage:
//   node test/e2e-web.mjs [screenshotDir]
// Story: add item -> cart -> checkout -> leave -> skip the wait -> ReCart message in the inbox ->
// open the one-time link -> checkout shows points applied -> order placed -> dashboard shows the recovery.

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

  const store = await newTab(`${BASE}/`);
  await evaluate(store, `localStorage.clear(); localStorage.setItem('recart.customerId','demo-taro'); true`);
  // Points accounts page: enroll an eligible card; the new account should celebrate.
  await send("browsingContext.navigate", { context: store, url: `${BASE}/store/points.html`, wait: "complete" });
  await waitFor(store, `document.querySelector('[data-enroll]')`, "points page with an eligible card");
  await evaluate(store, `document.querySelector('[data-enroll]').click()`);
  await waitFor(store, `document.querySelector('.wiz [name="postcode"]')`, "enrollment step 1: card");
  await new Promise((r) => setTimeout(r, 700));
  await shot(store, "00a-enroll-card");
  await evaluate(store, `document.querySelector('.wiz [name="postcode"]').value = '153-0064'; document.querySelector('.wiz [data-next]').click()`);
  await waitFor(store, `document.querySelector('.wiz .partner')`, "enrollment step 2: partner sign-in");
  await shot(store, "00b-enroll-signin");
  await evaluate(store, `document.querySelector('.wiz [data-next]').click()`);
  await waitFor(store, `document.querySelector('.wiz [name="terms"]')`, "enrollment step 3: allow", 6000);
  await shot(store, "00c-enroll-allow");
  await evaluate(store, `{ const w = document.querySelector('.wiz'); w.querySelector('[name="terms"]').checked = true; const p = w.querySelector('[name="promo"]'); if (p) p.checked = true; w.querySelector('[data-next]').click(); }`);
  await waitFor(store, `document.querySelector('.wiz .done')`, "enrollment step 4: done", 6000);
  await new Promise((r) => setTimeout(r, 900));
  await shot(store, "00d-enroll-done");
  await waitFor(store, `document.querySelector('#enrolled .acct.celebrate .badge-new')`, "points page shows the new account");
  await evaluate(store, `document.querySelector('.wiz [data-close]').click()`);
  await evaluate(store, `localStorage.clear(); localStorage.setItem('recart.customerId','demo-hanako'); true`);
  const dash = await newTab(`${BASE}/dashboard.html`);
  await waitFor(dash, `document.querySelectorAll('.kpi').length > 0`, "dashboard renders");

  await send("browsingContext.navigate", { context: store, url: `${BASE}/store/`, wait: "complete" });
  await waitFor(store, `document.querySelectorAll('#catalog button').length > 0`, "catalog");
  await waitFor(store, `document.querySelector('.demo-footer')?.textContent.includes('synthetic data')`, "footer line");
  await evaluate(store, `document.querySelector('#catalog button[data-asin="B0DEMO0001"]').click()`);
  await waitFor(store, `document.querySelector('[data-buy="B0DEMO0001"] .qty span')?.textContent === '1'`, "add to cart turns into a quantity stepper");
  await send("browsingContext.navigate", { context: store, url: `${BASE}/store/cart.html`, wait: "complete" });
  await waitFor(store, `!document.getElementById('checkout').disabled`, "cart");
  await shot(store, "00-cart");
  await evaluate(store, `document.getElementById('checkout').click()`);
  await waitFor(store, `location.pathname === '/store/spc.html' && document.getElementById('use-partner-points')`, "SPC page");
  await shot(store, "01-spc");
  await evaluate(store, `document.getElementById('change-pay').click()`);
  await waitFor(store, `!document.getElementById('pay-view').classList.contains('hidden') && document.querySelectorAll('#cards .pay-row').length >= 2`, "payment method page");
  await new Promise((r) => setTimeout(r, 600));
  await shotFull(store, "01b-payment-method");
  await evaluate(store, `document.getElementById('use-pay').click()`);
  await waitFor(store, `!document.getElementById('review-view').classList.contains('hidden')`, "back to review");
  // Use Partner Points: opens the payment page at the points list; pick Recruit Points and type an amount.
  await evaluate(store, `document.getElementById('use-partner-points').click()`);
  await waitFor(store, `!document.getElementById('pay-view').classList.contains('hidden') && document.querySelector('[data-pick="RecruitPoints"]')`, "points on payment page");
  await evaluate(store, `document.querySelector('[data-pick="RecruitPoints"]').click()`);
  await waitFor(store, `document.querySelector('[data-pts-input="RecruitPoints"]')`, "points amount box");
  await evaluate(store, `{ const i = document.querySelector('[data-pts-input="RecruitPoints"]'); i.value = '500'; i.dispatchEvent(new Event('input', { bubbles: true })); }`);
  await waitFor(store, `document.getElementById('grand').textContent === '¥1,340'`, "order total after 500 Recruit Points");
  await new Promise((r) => setTimeout(r, 600));
  await shot(store, "01c-partner-points");
  await evaluate(store, `document.getElementById('use-pay').click()`);
  await waitFor(store, `document.querySelector('#points .points-row.applied')`, "review shows the points in use");
  await shot(store, "01d-review-with-points");
  await evaluate(store, `document.querySelector('[data-remove-points]').click()`);
  await waitFor(store, `!document.getElementById('review-view').classList.contains('hidden')`, "back to review");
  await evaluate(store, `document.getElementById('skip-wait').click()`);

  await waitFor(store, `location.pathname === '/store/' && !document.getElementById('recart-toast')?.classList.contains('hidden') && document.querySelector('#recart-toast a[href^="/r.html?t="]')`, "ReCart notification on the store page", 20000);
  await send("browsingContext.activate", { context: store });
  await sleep(600); // let the slide-in finish
  await shot(store, "02-notification");
  await send("browsingContext.navigate", { context: store, url: `${BASE}/store/inbox.html`, wait: "complete" });
  await waitFor(store, `document.querySelector('.inbox-msg a[data-link]')`, "message in the inbox");
  await shot(store, "03-inbox");
  const link = await evaluate(store, `document.querySelector('.inbox-msg a[data-link]').getAttribute('href')`);
  if (!/^\/r\.html\?t=[\w-]+$/.test(link)) throw new Error(`Unexpected link ${link}`);

  await evaluate(store, `document.querySelector('.inbox-msg a[data-link]').click()`);
  await waitFor(store, `location.pathname === '/store/spc.html' && !document.getElementById('recart-banner').classList.contains('hidden') && document.querySelector('.points-row.applied')`, "SPC with points applied");
  await shot(store, "04-spc-points-applied");
  const grand = await evaluate(store, `document.getElementById('grand').textContent`);
  const total = await evaluate(store, `document.getElementById('total').textContent`);
  const points = await evaluate(store, `document.getElementById('points-amount').textContent`);
  if (grand !== "¥640" || total !== "¥1,840") throw new Error(`Expected ¥640 to pay of ¥1,840, got ${grand} of ${total}`);
  await evaluate(store, `document.getElementById('place').click()`);
  await waitFor(store, `location.pathname === '/store/thankyou.html' && !document.getElementById('recart').classList.contains('hidden')`, "thank you page, recovered");
  await shot(store, "05-thank-you");

  await send("browsingContext.activate", { context: dash });
  await waitFor(dash, `[...document.querySelectorAll('.kpi .value')].some(v => v.textContent.includes('¥1,840'))`, "dashboard shows recovered GMS (live, other tab)", 15000);
  const recovered = await evaluate(dash, `[...document.querySelectorAll('.kpi')].find(k => k.textContent.includes('Recovered orders')).querySelector('.value').textContent`);
  await shot(dash, "06-dashboard");

  // Simulated batch and what-if still work.
  await evaluate(dash, `document.getElementById('sim-count').value = 300; document.getElementById('sim-run').click(); true`);
  await waitFor(dash, `document.getElementById('view').value === 'simulated' && Number(document.querySelector('.kpi .value').textContent) === 300`, "simulated batch", 20000);
  await shot(dash, "07-dashboard-simulated");
  const whatIf = await evaluate(dash, `document.querySelector('#whatif .value').textContent`);

  if (errors.length) throw new Error(`Console errors: ${errors.join(" | ")}`);
  console.log(`OK. Static site: recovered SPC total ${total}, points ${points}, to pay ${grand}; dashboard recovered orders ${recovered}, GMS ¥1,840; simulated 300 drop-offs; what-if ${whatIf} orders/month. Screenshots in ${SHOTS}`);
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
