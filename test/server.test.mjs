import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.mjs";
import { config as defaults } from "../src/config.mjs";

let app;
let base;

before(async () => {
  app = createApp({ ...defaults, llmMode: "template", ignoreQuietHours: true, port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => app.server.close());

const post = (path, body, headers = {}) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("listens on loopback only", () => {
  assert.equal(app.server.address().address, "127.0.0.1");
});

test("rejects calls from other websites and non-JSON bodies", async () => {
  const evil = await post("/api/demo/reset", {}, { origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  const crossSite = await fetch(`${base}/api/status`, { headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(crossSite.status, 403);
  const form = await fetch(`${base}/api/demo/reset`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
  assert.equal(form.status, 415);
  const ext = await post("/api/extension/event", { type: "spc_view", host: "shop.example.test", externalPurchaseId: "p-123", customerId: "demo-hanako", totalYen: 1840 }, { origin: "chrome-extension://abc" });
  assert.equal(ext.status, 200);
});

test("does not serve files outside public/", async () => {
  const r = await fetch(`${base}/..%2fserver.mjs`);
  assert.equal(r.status, 404);
  const ok = await fetch(`${base}/store/`);
  assert.equal(ok.status, 200);
});

test("full flow over HTTP", async () => {
  const { purchaseId } = await (await post("/api/cart/checkout", { customerId: "demo-hanako", items: [{ asin: "B0DEMO0001", quantity: 1 }] })).json();
  assert.ok(purchaseId);
  await post("/api/demo/abandon-now", { purchaseId });
  await new Promise((r) => setTimeout(r, 50));
  const { contacts } = await (await fetch(`${base}/api/contacts?customerId=demo-hanako`)).json();
  const contact = contacts.pop();
  assert.equal(contact.status, "ringing");
  await post(`/api/contacts/${contact.id}/answer`, {});
  const said = await (await post(`/api/contacts/${contact.id}/say`, { text: "はい" })).json();
  assert.equal(said.result.intent, "accept");
  const redirect = await fetch(`${base}/r/${said.contact.linkToken}`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  const fresh = new URL(redirect.headers.get("location"), base).searchParams.get("purchase");
  const { order } = await (await post("/api/orders", { purchaseId: fresh, pointsProgram: "VPoints" })).json();
  assert.equal(order.recoveredBy, contact.id);
  const metrics = await (await fetch(`${base}/api/metrics`)).json();
  assert.equal(metrics.live.recovered, 1);
});

test("tts returns 204 when Polly is off", async () => {
  const r = await fetch(`${base}/api/tts?text=hello&lang=en`);
  assert.equal(r.status, 204);
});
