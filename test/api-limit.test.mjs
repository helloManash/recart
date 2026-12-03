// CART_DROP limit per customer, against a tiny in-memory stand-in for the Upstash REST API.
import test from "node:test";
import assert from "node:assert/strict";

import { authCookie } from "./auth-helper.mjs";
process.env.KV_REST_API_URL = "https://kv.example.test";
process.env.KV_REST_API_TOKEN = "test";
process.env.ALLOWED_PHONES = "+910000000001";
process.env.QUEUE_URL = "https://queue.example.test/api/queue";
process.env.MAX_EVENTS_PER_CUSTOMER = "4";

const kv = new Map();
let queued = 0;
let queueOk = true;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://queue.example.test")) {
    queued += 1;
    return new Response("{}", { status: queueOk ? 200 : 401 });
  }
  const [cmd, key, ...rest] = JSON.parse(init.body);
  let result = null;
  if (cmd === "GET") result = kv.has(key) ? kv.get(key) : null;
  else if (cmd === "SET") { kv.set(key, rest[0]); result = "OK"; }
  else if (cmd === "INCR") { kv.set(key, String(Number(kv.get(key) || 0) + 1)); result = Number(kv.get(key)); }
  else if (cmd === "DECR") { kv.set(key, String(Number(kv.get(key) || 0) - 1)); result = Number(kv.get(key)); }
  else if (cmd === "DEL") { for (const k of [key, ...rest]) kv.delete(k); result = 1; }
  else if (cmd === "LPUSH") { kv.set(key, [rest[0], ...(kv.get(key) || [])]); result = kv.get(key).length; }
  else if (cmd === "LRANGE") result = (kv.get(key) || []).slice(rest[0], Number(rest[1]) + 1);
  else result = "OK";
  return new Response(JSON.stringify({ result }), { status: 200 });
};

const { default: cartDrop } = await import("../api/cart-drop.js");
const call = (body) => new Promise((resolve) => {
  const res = { statusCode: 200, setHeader() {}, end(s) { resolve(JSON.parse(s)); } };
  cartDrop({ method: "POST", headers: { host: "recart.test", cookie: authCookie() }, body }, res);
});
const session = { customer: { id: "demo-hanako", phoneNumber: "+910000000001", locale: "en-US" }, cart: { total: { amount: 1840, currency: "JPY" } }, consent: { marketingContact: true, voiceCalls: true } };
const { default: consentApi } = await import("../api/consent.js");
const callConsent = (method, body, url = "/api/consent") => new Promise((resolve) => {
  const res = { statusCode: 200, setHeader() {}, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
  consentApi({ method, url, headers: { host: "recart.test", cookie: authCookie() }, body }, res);
});

test("a customer gets at most MAX_EVENTS_PER_CUSTOMER events; failed sends don't count", async () => {
  queueOk = false;
  const failed = await call({ sessionId: "s-fail", session });
  assert.equal(failed.delivery.sent, false);
  assert.equal(failed.delivery.count, 0);
  queueOk = true;
  for (let i = 1; i <= 4; i += 1) {
    const r = await call({ sessionId: `s-${i}`, session });
    assert.equal(r.delivery.sent, true, `event ${i}`);
    assert.equal(r.delivery.count, i);
  }
  const fifth = await call({ sessionId: "s-5", session });
  assert.equal(fifth.delivery.sent, false);
  assert.match(fifth.delivery.reason, /limit reached: 4 events per customer/);
  assert.equal(queued, 5); // 1 failed + 4 sent; the 5th never reached the queue
});

test("the same session is only sent once", async () => {
  const again = await call({ sessionId: "s-1", session });
  assert.equal(again.skipped, "already sent");
});

test("consent saved at enrollment is stored with history and overrides the page's copy", async () => {
  const saved = await callConsent("POST", { customerId: "demo-taro", phoneNumber: "+910000000001", program: "RecruitPoints", consent: { marketingContact: true, voiceCalls: false, sms: true }, source: "enrollment", termsAccepted: true });
  assert.equal(saved.body.stored, true);
  const got = await callConsent("GET", null, "/api/consent?customerId=demo-taro");
  assert.equal(got.body.current.consent.voiceCalls, false);
  assert.deepEqual(got.body.current.programs, ["RecruitPoints"]);
  assert.equal(got.body.history.length, 1);
  assert.ok(!got.body.byProgram.RecruitPoints.phoneNumber.includes("0000000001"));
  // The page says calls are fine, but the saved record says no: the saved record wins.
  const r = await call({ sessionId: "s-taro", session: { ...session, customer: { ...session.customer, id: "demo-taro" } } });
  assert.equal(r.delivery.sent, false);
  assert.equal(r.event.consent.source, "enrollment");
});

test("un-enrolling removes that account's consent; the last one deletes the record and history", async () => {
  await callConsent("POST", { customerId: "demo-kenji", program: "VPoints", consent: { marketingContact: true, voiceCalls: true } });
  await callConsent("POST", { customerId: "demo-kenji", program: "DocomoPoints", consent: { marketingContact: true, sms: true } });
  let got = await callConsent("GET", null, "/api/consent?customerId=demo-kenji");
  assert.equal(got.body.current.consent.voiceCalls, true);
  const one = await callConsent("DELETE", { customerId: "demo-kenji", program: "VPoints" });
  assert.equal(one.body.deleted, "VPoints");
  assert.equal(one.body.current.consent.voiceCalls, false);
  assert.equal(one.body.current.consent.sms, true);
  const last = await callConsent("DELETE", { customerId: "demo-kenji", program: "DocomoPoints" });
  assert.equal(last.body.deleted, "all");
  got = await callConsent("GET", null, "/api/consent?customerId=demo-kenji");
  assert.equal(got.body.current, null);
  assert.equal(got.body.history.length, 0);
  assert.ok(!kv.has("consent:demo-kenji") && !kv.has("consent-log:demo-kenji"));
});

test("MAX_EVENTS_PER_CUSTOMER=0 means no limit", async () => {
  process.env.MAX_EVENTS_PER_CUSTOMER = "0";
  queueOk = true;
  for (let i = 0; i < 6; i += 1) {
    const r = await call({ sessionId: `pur_nolimit_${i}`, session });
    assert.equal(r.delivery.sent, true, `call ${i + 1}`);
  }
  process.env.MAX_EVENTS_PER_CUSTOMER = "4";
});
