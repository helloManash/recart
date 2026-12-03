// /cart/resume: signed link -> that session's cart with the stored points applied; anything else -> "not valid".
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { authCookie } from "./auth-helper.mjs";

process.env.KV_REST_API_URL = "https://kv.example.test";
process.env.KV_REST_API_TOKEN = "test";
process.env.ALLOWED_PHONES = "+910000000001";
process.env.QUEUE_URL = "https://queue.example.test/api/queue";
process.env.DISCOUNT_LINK_SECRET = "test-secret-only-for-tests";

const kv = new Map();
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://queue.example.test")) return new Response('{"status":"CALLING"}', { status: 202 });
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

const { default: cartDrop } = await import("../api/cart-drop.js");
const { default: resume } = await import("../api/resume.js");
const run = (handler, req) => new Promise((resolve) => {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(s) { resolve({ status: this.statusCode, headers: this.headers, body: s }); } };
  handler({ headers: { host: "recart.test", cookie: authCookie() }, ...req }, res);
});
const sign = (sessionId, eventId, exp, secret = process.env.DISCOUNT_LINK_SECRET) => createHmac("sha256", secret).update(`${sessionId}.${eventId}.${exp}`).digest("hex");
const url = (p) => `/cart/resume?${new URLSearchParams(p)}`;

const session = {
  customer: { id: "demo-hanako", name: "Hanako", phoneNumber: "+910000000001", locale: "en-US" },
  cart: { items: [{ asin: "B0DEMO0001", title: "Steel bottle", quantity: 2, amount: 1380 }], total: { amount: 1840, currency: "JPY" } },
  pointsAccounts: [{ programName: "V POINT", available: 1200, yenPerPoint: 1 }, { programName: "Recruit Points", available: 800, yenPerPoint: 1 }],
  consent: { marketingContact: true, voiceCalls: true },
};

let eventId;
test("the cart drop saves eventId, linkOpenedAt and the recommendation on the session", async () => {
  const r = await run(cartDrop, { method: "POST", body: { sessionId: "pur_r1", session } });
  eventId = JSON.parse(r.body).event.eventId;
  const rec = JSON.parse(kv.get("session:pur_r1"));
  assert.equal(rec.eventId, eventId);
  assert.equal(rec.linkOpenedAt, null);
  assert.deepEqual(rec.suggestion.pointsValue, { amount: 1200, currency: "JPY" });
  assert.equal(rec.suggestion.pointsProgramName, "V POINT");
});

test("a valid link shows the cart with the stored points applied, and no phone number", async () => {
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  const r = await run(resume, { method: "GET", url: url({ sessionId: "pur_r1", eventId, exp, sig: sign("pur_r1", eventId, exp) }) });
  assert.equal(r.status, 200);
  assert.match(r.body, /¥1,200 applied with V POINT/);
  assert.match(r.body, /Left to pay<\/span><b>¥640/);
  assert.match(r.body, /Steel bottle/);
  assert.match(r.body, /"program":"VPoints","pointsYen":1200/);
  assert.doesNotMatch(r.body, /\+91|0000000001|consent|phone/i);
  assert.equal(r.headers["referrer-policy"], "no-referrer");
  assert.match(r.headers["x-robots-tag"], /noindex/);
  assert.match(r.headers["cache-control"], /no-store/);
  const opened = JSON.parse(kv.get("session:pur_r1")).linkOpenedAt;
  assert.ok(opened);
  await run(resume, { method: "GET", url: url({ sessionId: "pur_r1", eventId, exp, sig: sign("pur_r1", eventId, exp) }) });
  assert.equal(JSON.parse(kv.get("session:pur_r1")).linkOpenedAt, opened, "first open time is kept");
});

test("points come from the record, not the URL", async () => {
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  const r = await run(resume, { method: "GET", url: `${url({ sessionId: "pur_r1", eventId, exp, sig: sign("pur_r1", eventId, exp) })}&pointsValue=99999&pointsProgramName=d%20POINT` });
  assert.match(r.body, /¥1,200 applied with V POINT/);
});

test("every bad link gets the same 'not valid' page and no cart data", async () => {
  const now = Math.floor(Date.now() / 1000);
  const exp = String(now + 3600);
  const good = sign("pur_r1", eventId, exp);
  const flip = good.slice(0, -1) + (good.at(-1) === "0" ? "1" : "0");
  const cases = [
    { sessionId: "pur_r1", eventId, exp, sig: flip },                                         // one character changed
    { sessionId: "pur_r1", eventId, exp: String(now - 10), sig: sign("pur_r1", eventId, String(now - 10)) }, // expired
    { sessionId: "pur_r1", eventId: "other-event", exp, sig: sign("pur_r1", "other-event", exp) },           // event doesn't match the record
    { sessionId: "pur_nope", eventId, exp, sig: sign("pur_nope", eventId, exp) },             // no such session
    { sessionId: "pur_r1", eventId, exp, sig: sign("pur_r1", eventId, exp, "wrong-secret") }, // signed with another secret
    { sessionId: "pur_r1", eventId, exp },                                                    // missing sig
    { sessionId: "pur_r1", eventId, exp, sig: "ZZ" },
  ];
  for (const c of cases) {
    const r = await run(resume, { method: "GET", url: url(c) });
    assert.match(r.body, /This link has expired or is not valid/, JSON.stringify(c));
    assert.doesNotMatch(r.body, /Steel bottle|applied with|¥/, JSON.stringify(c));
  }
  const saved = process.env.DISCOUNT_LINK_SECRET;
  delete process.env.DISCOUNT_LINK_SECRET;
  const r = await run(resume, { method: "GET", url: url({ sessionId: "pur_r1", eventId, exp, sig: good }) });
  assert.match(r.body, /not valid/);
  process.env.DISCOUNT_LINK_SECRET = saved;
});

test("after an order from the link, the same link is not valid", async () => {
  const { default: complete } = await import("../api/resume-complete.js");
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  const link = url({ sessionId: "pur_r1", eventId, exp, sig: sign("pur_r1", eventId, exp) });
  assert.match((await run(resume, { method: "GET", url: link })).body, /applied with V POINT/);
  assert.equal((await run(complete, { method: "POST", body: { sessionId: "pur_r1", eventId: "wrong" } })).status, 404);
  assert.equal((await run(complete, { method: "POST", body: { sessionId: "pur_r1", eventId } })).status, 200);
  const r = await run(resume, { method: "GET", url: link });
  assert.match(r.body, /This link has expired or is not valid/);
  assert.doesNotMatch(r.body, /applied with/);
});

test("a session ordered the normal way also makes its link not valid", async () => {
  await run(cartDrop, { method: "POST", body: { sessionId: "pur_r2", session } });
  const rec = JSON.parse(kv.get("session:pur_r2"));
  kv.set("session:pur_r2", JSON.stringify({ ...rec, status: "placed" }));
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  const r = await run(resume, { method: "GET", url: url({ sessionId: "pur_r2", eventId: rec.eventId, exp, sig: sign("pur_r2", rec.eventId, exp) }) });
  assert.match(r.body, /not valid/);
});
