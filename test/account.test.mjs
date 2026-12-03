// Your Account: a tester saves a mobile number, and drop-off calls go to it (not to a number the page sends).
import test from "node:test";
import assert from "node:assert/strict";
import { authCookie, mint } from "./auth-helper.mjs";

process.env.KV_REST_API_URL = "https://kv.example.test";
process.env.KV_REST_API_TOKEN = "test";
process.env.ALLOWED_PHONES = "+919876543210,+910000000001";
process.env.QUEUE_URL = "https://queue.example.test/api/queue";

const kv = new Map();
const queued = [];
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://queue.example.test")) { queued.push(JSON.parse(init.body)); return new Response('{"status":"CALLING"}', { status: 202 }); }
  const [cmd, key, ...rest] = JSON.parse(init.body);
  let result = null;
  if (cmd === "GET") result = kv.has(key) ? kv.get(key) : null;
  else if (cmd === "SET") { kv.set(key, rest[0]); result = "OK"; }
  else if (cmd === "INCR") { kv.set(key, String(Number(kv.get(key) || 0) + 1)); result = Number(kv.get(key)); }
  else if (cmd === "DECR") { kv.set(key, String(Number(kv.get(key) || 0) - 1)); result = Number(kv.get(key)); }
  else if (cmd === "LPUSH") { kv.set(key, [rest[0], ...(kv.get(key) || [])]); result = 1; }
  else result = "OK";
  return new Response(JSON.stringify({ result }), { status: 200 });
};

const { default: account } = await import("../api/account.js");
const { default: cartDrop } = await import("../api/cart-drop.js");
const run = (handler, req, cookie = authCookie()) => new Promise((resolve) => {
  const res = { statusCode: 200, setHeader() {}, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
  handler({ headers: { host: "recart.test", cookie }, ...req }, res);
});
const drop = (sessionId, phone = "+910000000001", cookie) => run(cartDrop, { method: "POST", body: { sessionId, session: {
  customer: { id: "demo-hanako", phoneNumber: phone, locale: "en-US" },
  cart: { items: [{ asin: "B0DEMO0001", title: "Bottle", quantity: 1, amount: 1380 }], total: { amount: 1840, currency: "JPY" } },
  pointsAccounts: [{ programName: "V POINT", available: 1200, yenPerPoint: 1 }], consent: { marketingContact: true, voiceCalls: true } } } }, cookie);

test("no saved number: calls use the number on the session", async () => {
  const r = await drop("pur_a0");
  assert.equal(queued.at(-1).customer.phoneNumber, "+910000000001");
  assert.equal(r.body.delivery.sent, true);
});

test("save a mobile number on Your Account; later calls go to it", async () => {
  let r = await run(account, { method: "GET" });
  assert.equal(r.body.phone, null);
  r = await run(account, { method: "POST", body: { phone: "98765 43210" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.phone, "+919876543210");
  assert.equal(r.body.phoneSource, "saved");
  assert.equal(r.body.callsAllowed, true);
  await drop("pur_a1", "+910000000001"); // the page sends another number: ignored
  assert.equal(queued.at(-1).customer.phoneNumber, "+919876543210");
});

test("a saved number is callable even if it isn't in ALLOWED_PHONES", async () => {
  const r = await run(account, { method: "POST", body: { phone: "+81 90-1111-2222" } });
  assert.equal(r.body.phone, "+819011112222");
  assert.equal(r.body.callsAllowed, true);
  const d = await drop("pur_a2");
  assert.equal(d.body.delivery.sent, true);
  assert.equal(queued.at(-1).customer.phoneNumber, "+819011112222");
});

test("without a saved number, a number the page sends must still be in ALLOWED_PHONES", async () => {
  const fresh = authCookie(mint({ sub: "u-9", email: "priya@example.com", name: "Priya" }));
  const n = queued.length;
  const d = await drop("pur_a3", "+447700900123", fresh);
  assert.equal(queued.length, n);
  assert.match(d.body.delivery.reason, /ALLOWED_PHONES/);
});

test("bad numbers are rejected; delete falls back to the sign-in number", async () => {
  for (const bad of ["", "hello", "12", "a@b.com"]) assert.equal((await run(account, { method: "POST", body: { phone: bad } })).status, 400, bad);
  const withPhone = authCookie(mint({ phone_number: "+910000000001" }));
  const r = await run(account, { method: "DELETE" }, withPhone);
  assert.equal(r.body.phone, "+910000000001");
  assert.equal(r.body.phoneSource, "sign-in");
});

test("each tester has their own number", async () => {
  const other = authCookie(mint({ sub: "u-2", email: "taro@example.com", name: "Taro" }));
  await run(account, { method: "POST", body: { phone: "+919876543210" } }, other);
  assert.equal((await run(account, { method: "GET" }, other)).body.phone, "+919876543210");
  assert.notEqual((await run(account, { method: "GET" })).body.phone, "+919876543210");
});

test("cross-site writes are refused", async () => {
  const res = await new Promise((resolve) => {
    const r = { statusCode: 200, setHeader() {}, end(s) { resolve({ status: this.statusCode }); } };
    account({ method: "POST", headers: { host: "recart.test", origin: "https://evil.example", cookie: authCookie() }, body: { phone: "+919876543210" } }, r);
  });
  assert.equal(res.status, 403);
});
