// Vercel functions: CART_DROP event shape, allow-list, and that nothing breaks without a database.
import test from "node:test";
import assert from "node:assert/strict";

process.env.ALLOWED_PHONES = "+910000000001";
process.env.QUEUE_URL = "https://queue.example.test/api/queue";
delete process.env.KV_REST_API_URL;
delete process.env.UPSTASH_REDIS_REST_URL;
const { default: cartDrop } = await import("../api/cart-drop.js");

function call(handler, body, headers = { host: "recart.test" }) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
    handler({ method: "POST", headers, body }, res);
  });
}
const session = (phone) => ({
  customer: { id: "demo-hanako", name: "Hanako", phoneNumber: phone, locale: "ja-JP" },
  cart: { items: [{ asin: "B0DEMO0001", title: "Bottle", quantity: 1, amount: 1380 }], total: { amount: 1840, currency: "JPY" } },
  points: { programName: "d POINT", available: 3000, value: { amount: 1840, currency: "JPY" } },
});

test("cart drop sends a CART_DROP event in the agreed schema to the queue", async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response("{\"ok\":true}", { status: 200 }); };
  const r = await call(cartDrop, { sessionId: "pur_1", session: session("+910000000001") });
  assert.equal(r.status, 200);
  assert.equal(r.body.delivery.sent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://queue.example.test/api/queue");
  const e = sent[0].body;
  assert.equal(e.schemaVersion, "1.0");
  assert.equal(e.eventType, "CART_DROP");
  assert.equal(e.sessionId, "pur_1");
  assert.match(e.eventId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(e.customer, { phoneNumber: "+910000000001", locale: "ja-JP" });
  assert.deepEqual(e.cart.total, { amount: 1840, currency: "JPY" });
  assert.deepEqual(e.suggestedPaymentMethod, { type: "POINTS", pointsProgramName: "d POINT", pointsAvailable: 3000, pointsValue: { amount: 1840, currency: "JPY" } });
  assert.ok(!r.body.event.customer.phoneNumber.includes("0000000001"), "response masks the phone");
});

test("numbers outside ALLOWED_PHONES are never sent to the queue", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response("{}"); };
  const r = await call(cartDrop, { sessionId: "pur_2", session: session("+919999999999") });
  assert.equal(r.body.delivery.sent, false);
  assert.equal(calls, 0);
});

test("cross-site calls are refused", async () => {
  const r = await call(cartDrop, { sessionId: "pur_3", session: session("+910000000001") }, { host: "recart.test", origin: "https://evil.example" });
  assert.equal(r.status, 403);
});
