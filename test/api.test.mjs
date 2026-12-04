// Vercel functions: CART_DROP event shape, allow-list, and that nothing breaks without a database.
import test from "node:test";
import assert from "node:assert/strict";

import { authCookie } from "./auth-helper.mjs";
process.env.ALLOWED_PHONES = "+910000000001";
process.env.QUEUE_URL = "https://queue.example.test/api/queue";
delete process.env.KV_REST_API_URL;
delete process.env.UPSTASH_REDIS_REST_URL;
const { default: cartDrop } = await import("../api/cart-drop.js");

function call(handler, body, headers = { host: "recart.test", cookie: authCookie() }) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
    handler({ method: "POST", headers, body }, res);
  });
}
const session = (phone) => ({
  customer: { id: "demo-hanako", name: "Hanako", phoneNumber: phone, locale: "ja-JP" },
  cart: { items: [{ asin: "B0DEMO0001", title: "Bottle", quantity: 1, amount: 1380 }], total: { amount: 1840, currency: "JPY" } },
  points: { programName: "d POINT", available: 3000, value: { amount: 1840, currency: "JPY" } },
  consent: { marketingContact: true, voiceCalls: true, sms: true },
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
  assert.deepEqual(e.customer, { phoneNumber: "+910000000001", locale: "ja-JP", email: "hanako@example.com" });
  assert.equal(r.body.event.customer.email, "h…@example.com", "response masks the email");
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
  const r = await call(cartDrop, { sessionId: "pur_3", session: session("+910000000001") }, { host: "recart.test", origin: "https://evil.example", cookie: authCookie() });
  assert.equal(r.status, 403);
});

test("best points: biggest discount wins, then soonest expiry, with a reason", async () => {
  const { chooseBestPoints } = await import("../api/_lib/choose.js");
  const accounts = [
    { programName: "V POINT", available: 1200, yenPerPoint: 1 },
    { programName: "Recruit Points", available: 800, yenPerPoint: 1, expiresAt: "2026-12-13T00:00:00Z" },
    { programName: "d POINT", available: 500, yenPerPoint: 1 },
  ];
  const big = chooseBestPoints(accounts, 1840);
  assert.equal(big.best.pointsProgramName, "V POINT");
  assert.equal(big.best.pointsValue.amount, 1200);
  assert.equal(big.remainingToPay.amount, 640);
  assert.match(big.reason, /biggest discount of the 3 programs/);
  assert.equal(big.alternatives.length, 2);
  const small = chooseBestPoints(accounts, 659);
  assert.equal(small.best.pointsProgramName, "Recruit Points");
  assert.match(small.reason, /same discount.*expire on 13 Dec 2026/);
  assert.equal(chooseBestPoints([], 1000), null);
});

test("the CART_DROP event carries the chosen points and the reason", async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); };
  const s = session("+910000000001");
  s.pointsAccounts = [{ programName: "V POINT", available: 1200 }, { programName: "d POINT", available: 500 }];
  const r = await call(cartDrop, { sessionId: "pur_best", session: s });
  const m = r.body.event.suggestedPaymentMethod;
  assert.equal(m.type, "POINTS");
  assert.equal(m.pointsProgramName, "V POINT");
  assert.deepEqual(m.pointsValue, { amount: 1200, currency: "JPY" });
  assert.ok(m.selectionReason.length > 10);
  assert.equal(r.body.event.alternativePaymentMethods[0].pointsProgramName, "d POINT");
  assert.equal(sent[0].suggestedPaymentMethod.pointsProgramName, "V POINT");
});

test("without Bedrock the event still gets a customer message from the template", async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); };
  const s = session("+910000000001");
  s.customer.locale = "ja-JP";
  s.pointsAccounts = [{ programName: "V POINT", available: 1200 }];
  const r = await call(cartDrop, { sessionId: "pur_msg", session: s });
  assert.equal(r.body.event.customerMessage.generatedBy, "template");
  assert.match(r.body.event.customerMessage.text, /1,200円分/);
});

test("no consent for calls means nothing goes to the voice queue", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response("{}"); };
  const s = session("+910000000001");
  s.consent = { marketingContact: true, voiceCalls: false, sms: true };
  const r = await call(cartDrop, { sessionId: "pur_noconsent", session: s });
  assert.equal(r.body.delivery.sent, false);
  assert.match(r.body.delivery.reason, /not allowed promotional phone calls/);
  assert.equal(r.body.event.consent.voiceCalls, false);
  assert.equal(calls, 0);
});

test("the queue API key goes in the Authorization header", async () => {
  process.env.QUEUE_API_KEY = "k-test";
  let headers;
  globalThis.fetch = async (url, init) => { headers = init.headers; return new Response("{}", { status: 200 }); };
  await call(cartDrop, { sessionId: "pur_auth", session: session("+910000000001") });
  assert.equal(headers.authorization, "Bearer k-test");
  delete process.env.QUEUE_API_KEY;
});

test("the queue gets exactly the agreed fields, integer amounts, and the secret as Bearer", async () => {
  process.env.QUEUE_API_SECRET = "s-test";
  let headers, body;
  globalThis.fetch = async (url, init) => { headers = init.headers; body = JSON.parse(init.body); return new Response('{"status":"CALLING"}', { status: 202 }); };
  const s = session("+910000000001");
  s.pointsAccounts = [{ programName: "V POINT", available: 1200 }, { programName: "d POINT", available: 500 }];
  const r = await call(cartDrop, { sessionId: "pur_schema", session: s });
  assert.equal(r.body.delivery.sent, true);
  assert.equal(headers.authorization, "Bearer s-test");
  assert.deepEqual(Object.keys(body).sort(), ["cart", "customer", "eventId", "eventType", "occurredAt", "schemaVersion", "sessionId", "suggestedPaymentMethod"]);
  assert.deepEqual(Object.keys(body.suggestedPaymentMethod).sort(), ["pointsAvailable", "pointsProgramName", "pointsValue", "type"]);
  assert.deepEqual(Object.keys(body.customer).sort(), ["email", "locale", "phoneNumber"]);
  assert.equal(body.suggestedPaymentMethod.pointsValue.currency, body.cart.total.currency);
  assert.ok(Number.isInteger(body.cart.total.amount));
  assert.ok(r.body.event.alternativePaymentMethods, "our log keeps the extras");
  delete process.env.QUEUE_API_SECRET;
});

test("5xx is retried with the same eventId; 4xx is not", async () => {
  const ids = [];
  let status = 502;
  globalThis.fetch = async (url, init) => { ids.push(JSON.parse(init.body).eventId); return new Response("{}", { status }); };
  const t0 = Date.now();
  const r = await call(cartDrop, { sessionId: "pur_retry", session: session("+910000000001") });
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 1);
  assert.equal(r.body.delivery.sent, false);
  assert.ok(Date.now() - t0 >= 5900);
  ids.length = 0; status = 400;
  await call(cartDrop, { sessionId: "pur_400", session: session("+910000000001") });
  assert.equal(ids.length, 1);
});

test("customer.email comes from the sign-in token (trimmed, lowercased), never the page, and is left out when missing", async () => {
  const { mint } = await import("./auth-helper.mjs");
  const { signedInEmail } = await import("../api/cart-drop.js");
  assert.equal(signedInEmail({ email: "  Taro@Example.COM " }), "taro@example.com");
  assert.equal(signedInEmail({}), "");
  assert.equal(signedInEmail({ email: "not an email" }), "");
  let body;
  globalThis.fetch = async (url, init) => { body = JSON.parse(init.body); return new Response('{"status":"CALLING"}', { status: 202 }); };
  const s = session("+910000000001");
  s.customer.email = "attacker@evil.example";
  await call(cartDrop, { sessionId: "pur_email_1", session: s }, { host: "recart.test", cookie: authCookie(mint({ email: " Taro@Example.com" })) });
  assert.equal(body.customer.email, "taro@example.com");
  await call(cartDrop, { sessionId: "pur_email_2", session: session("+910000000001") }, { host: "recart.test", cookie: authCookie(mint({ email: undefined })) });
  assert.equal("email" in body.customer, false);
});
