// Browser end-to-end check of the demo UI, driving headless Firefox over WebDriver BiDi.
// Not part of `npm test` (needs Firefox). Usage, with the server already running on 127.0.0.1:7420:
//   node test/e2e-ui.mjs [baseUrl] [screenshotDir]
// Walks the whole story: phone waits -> shopper checks out and leaves -> phone rings -> customer says yes
// -> SMS link -> SPC reopens with points applied -> order placed -> dashboard shows the recovery.

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:7420";
const SHOTS = process.argv[3] || join(tmpdir(), "recart-e2e");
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

async function newTab(url) {
  const { context } = await send("browsingContext.create", { type: "tab" });
  await send("browsingContext.navigate", { context, url, wait: "complete" });
  return context;
}

async function main() {
  await connect();
  await send("session.new", { capabilities: {} });
  // Reset and pick the Japanese demo customer.
  const hub = await newTab(`${BASE}/`);
  await evaluate(hub, `fetch('/api/demo/reset',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(()=>{localStorage.clear();localStorage.setItem('recart.customerId','demo-hanako')})`);

  const phone = await newTab(`${BASE}/phone.html`);
  const dash = await newTab(`${BASE}/dashboard.html`);
  const store = await newTab(`${BASE}/store/`);

  await waitFor(store, `document.querySelectorAll('#catalog button').length > 0`, "catalog");
  await evaluate(store, `document.querySelector('#catalog button[data-asin="B0DEMO0001"]').click()`);
  await send("browsingContext.navigate", { context: store, url: `${BASE}/store/cart.html`, wait: "complete" });
  await waitFor(store, `!document.getElementById('checkout').disabled`, "cart");
  await shot(store, "00-cart");
  await evaluate(store, `document.getElementById('checkout').click()`);
  await waitFor(store, `location.pathname === '/store/spc.html' && document.querySelector('#points .points-row')`, "SPC page");
  await shot(store, "01-spc");
  await evaluate(store, `document.getElementById('skip-wait').click()`);

  await waitFor(phone, `!document.getElementById('ringing').classList.contains('hidden')`, "phone ringing", 20000);
  await shot(phone, "02-ringing");
  await evaluate(phone, `document.getElementById('accept').click()`);
  await waitFor(phone, `document.querySelectorAll('#transcript .bubble').length >= 1 && document.querySelectorAll('#replies button').length > 0`, "call opening");
  await shot(phone, "03-call-opening");
  await evaluate(phone, `document.querySelector('#replies button').click()`); // "はい、お願いします"
  await waitFor(phone, `document.querySelector('#msgs .msg a[data-link]')`, "SMS with link", 20000);
  await evaluate(phone, `document.getElementById('tab-msgs').click()`);
  await shot(phone, "04-sms");
  const link = await evaluate(phone, `document.querySelector('#msgs .msg a[data-link]').dataset.link`);

  await send("browsingContext.navigate", { context: store, url: `${BASE}${link}`, wait: "complete" });
  await waitFor(store, `!document.getElementById('recart-banner').classList.contains('hidden') && document.querySelector('.points-row.applied')`, "SPC with points applied");
  await shot(store, "05-spc-points-applied");
  const grand = await evaluate(store, `document.getElementById('grand').textContent`);
  await evaluate(store, `document.getElementById('place').click()`);
  await waitFor(store, `location.pathname === '/store/thankyou.html'`, "thank you page");
  await shot(store, "06-thank-you");

  await send("browsingContext.activate", { context: dash });
  await waitFor(dash, `[...document.querySelectorAll('.kpi .value')].some(v => v.textContent.includes('¥1,840'))`, "dashboard shows recovered GMS", 15000);
  await shot(dash, "07-dashboard");
  console.log(`OK. Grand total after points on the recovered SPC: ${grand}. Screenshots in ${SHOTS}`);
}

main()
  .catch((error) => {
    console.error("E2E FAILED:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { ws?.close(); } catch {}
    firefox.kill("SIGTERM");
  });
