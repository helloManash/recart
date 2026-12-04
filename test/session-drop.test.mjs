// /api/session's own drop-off timer: an "exited" session gets its CART_DROP DROP_AFTER_SECONDS later, unless the
// shopper came back, paused on another page, or ordered (a later clientAt wins). Fake Upstash and queue.
import test from "node:test";
import assert from "node:assert/strict";
import { authCookie } from "./auth-helper.mjs";

process.env.ALLOWED_PHONES = "+910000000001";
process.env.QUEUE_URL = "https://queue.example.test/api/queue";
process.env.KV_REST_API_URL = "https://kv.example.test";
process.env.KV_REST_API_TOKEN = "test-token";
process.env.DROP_AFTER_SECONDS = "0.05";

const db = new Map();
let queued = [];
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://kv.example.test")) {
    const [cmd, key, ...rest] = JSON.parse(init.body);
    let result = null;
    if (cmd === "GET") result = db.get(key) ?? null;
    else if (cmd === "SET") { db.set(key, String(rest[0])); result = "OK"; }
    else if (cmd === "INCR" || cmd === "DECR") { result = Number(db.get(key) || 0) + (cmd === "INCR" ? 1 : -1); db.set(key, String(result)); }
    else if (cmd === "DEL") { db.delete(key); result = 1; }
    else if (cmd === "LRANGE") result = [];
    return new Response(JSON.stringify({ result }), { status: 200 });
  }
  queued.push(JSON.parse(init.body));
  return new Response("{\"ok\":true}", { status: 202 });
};
const { default: session } = await import("../api/session.js");
const { default: cartDrop } = await import("../api/cart-drop.js");

function call(handler, body) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
    handler({ method: "POST", headers: { host: "recart.test", cookie: authCookie() }, body }, res);
  });
}
const snap = (id) => ({
  sessionId: id,
  customer: { id: "demo-hanako", name: "Hanako", phoneNumber: "+910000000001", locale: "ja-JP" },
  consent: { marketingContact: true, voiceCalls: true, sms: true },
  cart: { items: [{ asin: "B0DEMO0001", title: "Bottle", quantity: 1, amount: 1380 }], total: { amount: 1840, currency: "JPY" } },
  points: { programName: "d POINT", available: 3000, value: { amount: 1840, currency: "JPY" } },
});

test("tab closed: CART_DROP goes out after the wait, once", async () => {
  queued = [];
  await call(session, { ...snap("s1"), status: "active", clientAt: 1000 });
  const r = await call(session, { sessionId: "s1", status: "exited", how: "pagehide", clientAt: 2000 }); // no cart: keeps the saved one
  assert.equal(r.status, 200);
  assert.equal(r.body.drop.delivery.sent, true);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].cart.total.amount, 1840);
  assert.equal(JSON.parse(db.get("session:s1")).status, "dropped");
  const again = await call(cartDrop, { sessionId: "s1", session: snap("s1") }); // the page's own timer, later
  assert.equal(again.body.skipped, "already sent");
  assert.equal(queued.length, 1);
});

test("came back (or paused elsewhere) before the wait ends: no CART_DROP, even if the exit arrives late", async () => {
  queued = [];
  const exit = call(session, { ...snap("s2"), status: "exited", clientAt: 2000 });
  await call(session, { ...snap("s2"), status: "active", clientAt: 3000 });
  assert.equal((await exit).body.drop.skipped, "came back to checkout, paused on another page, or ordered");
  await call(session, { ...snap("s3"), status: "active", clientAt: 5000 }); // the newer "active" got in first
  assert.ok((await call(session, { ...snap("s3"), status: "exited", clientAt: 4000 })).body.drop.skipped);
  assert.equal(queued.length, 0);
});

test("ordered: stays placed and never drops", async () => {
  queued = [];
  await call(session, { ...snap("s4"), status: "placed", clientAt: 1000 });
  const r = await call(session, { sessionId: "s4", status: "exited", clientAt: 2000 });
  assert.equal(r.body.status, "placed");
  assert.equal(queued.length, 0);
});

test("the server timer and the page's timer at once: one CART_DROP", async () => {
  queued = [];
  await call(session, { ...snap("s5"), status: "active", clientAt: 1000 });
  const [a, b] = await Promise.all([call(session, { sessionId: "s5", status: "exited", clientAt: 2000 }), new Promise((r) => setTimeout(r, 50)).then(() => call(cartDrop, { sessionId: "s5", session: snap("s5") }))]);
  assert.ok(a.body.drop && b.body);
  assert.equal(queued.length, 1);
});

test("on Vercel it answers at once and waits in waitUntil", async () => {
  queued = [];
  const pending = [];
  globalThis[Symbol.for("@vercel/request-context")] = { get: () => ({ waitUntil: (p) => pending.push(p) }) };
  try {
    const r = await call(session, { ...snap("s6"), status: "exited", clientAt: 2000 });
    assert.equal(r.status, 202);
    assert.equal(queued.length, 0);
    await Promise.all(pending);
    assert.equal(queued.length, 1);
  } finally {
    delete globalThis[Symbol.for("@vercel/request-context")];
  }
});
