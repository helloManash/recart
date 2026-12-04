// POST /api/notify: the voice backend asks ReCart to email the customer their signed cart link.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

process.env.KV_REST_API_URL = "https://kv.example.test";
process.env.KV_REST_API_TOKEN = "test";
process.env.NOTIFY_API_SECRET = "notify-secret-only-for-tests";
process.env.NOTIFY_ALLOWED_EMAILS = "demo@example.com, Other@Example.com";
process.env.NOTIFY_MAX_PER_HOUR = "3";

const kv = new Map();
globalThis.fetch = async (url, init) => {
  const [cmd, key, ...rest] = JSON.parse(init.body);
  let result = null;
  if (cmd === "GET") result = kv.has(key) ? kv.get(key) : null;
  else if (cmd === "SET") { kv.set(key, rest[0]); result = "OK"; }
  else if (cmd === "INCR") { kv.set(key, String(Number(kv.get(key) || 0) + 1)); result = Number(kv.get(key)); }
  else result = "OK";
  return new Response(JSON.stringify({ result }), { status: 200 });
};

const { notify, allowedLink, isNotifyRequest } = await import("../api/_lib/notify.js");
const { default: resume } = await import("../api/resume.js");
const { buildMessage, sendGmail } = await import("../api/_lib/gmail.js");

const LINK = "https://agentic-amazon-recart.vercel.app/cart/resume?sessionId=s1&eventId=e1&exp=1796400000&sig=" + "a".repeat(64);
const AUTH = { authorization: `Bearer ${process.env.NOTIFY_API_SECRET}` };
const sent = [];
const fakeSend = async (m) => { sent.push(m); return "250 2.0.0 OK queued"; };
const run = (req, opts = { send: fakeSend }, handler = (q, r) => notify(q, r, opts)) => new Promise((resolve) => {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
  handler({ url: "/api/notify", method: "POST", headers: { host: "recart.test", ...AUTH }, ...req }, res);
});
const body = (extra = {}) => ({ Text: "Here is your new cart link", link: LINK, MobileNumber: "+910000000001", Email: "demo@example.com", ...extra });

test("a valid request sends the email with the text and the link", async () => {
  const r = await run({ body: body({ eventId: "ev-1" }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "SENT");
  assert.equal(r.body.to, "d…@example.com");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "demo@example.com");
  assert.match(sent[0].text, /Here is your new cart link/);
  assert.ok(sent[0].text.includes(LINK));
  assert.ok(sent[0].html.includes(LINK.replace(/&/g, "&amp;")));
});

test("a retry with the same eventId does not send twice", async () => {
  const r = await run({ body: body({ eventId: "ev-1" }) });
  assert.equal(r.body.status, "ALREADY_SENT");
  assert.equal(sent.length, 1);
});

test("no secret, a wrong secret, or no secret configured is 401", async () => {
  assert.equal((await run({ headers: {}, body: body() })).status, 401);
  assert.equal((await run({ headers: { authorization: "Bearer wrong" }, body: body() })).status, 401);
  const saved = process.env.NOTIFY_API_SECRET;
  delete process.env.NOTIFY_API_SECRET;
  assert.equal((await run({ body: body() })).status, 401);
  process.env.NOTIFY_API_SECRET = saved;
});

test("only ReCart /cart/resume links with the signed parameters are sent", async () => {
  assert.equal(allowedLink(LINK), true);
  assert.equal(allowedLink(LINK.replace("agentic-amazon-recart", "recart-gamma")), true);
  assert.equal(allowedLink(LINK.replace("https:", "http:")), false);
  assert.equal(allowedLink(LINK.replace("agentic-amazon-recart.vercel.app", "evil.example")), false);
  assert.equal(allowedLink(LINK.replace("/cart/resume", "/store/")), false);
  assert.equal(allowedLink("https://agentic-amazon-recart.vercel.app/cart/resume?sessionId=s1"), false);
  assert.equal(allowedLink("javascript:alert(1)"), false);
  assert.equal((await run({ body: body({ link: "https://evil.example/x" }) })).status, 400);
});

test("the address must be valid and in NOTIFY_ALLOWED_EMAILS (case-insensitive)", async () => {
  assert.equal((await run({ body: body({ Email: undefined }) })).status, 400);
  assert.equal((await run({ body: body({ Email: "a@b.com\r\nBcc: x@y.com" }) })).status, 400);
  assert.equal((await run({ body: body({ Email: "stranger@example.com" }) })).status, 403);
  assert.equal((await run({ body: body({ Email: "other@example.com" }) })).status, 200);
});

test("more than NOTIFY_MAX_PER_HOUR emails to one address is 429", async () => {
  kv.delete("notify:count:other@example.com");
  for (let i = 0; i < 3; i++) assert.equal((await run({ body: body({ Email: "other@example.com" }) })).status, 200);
  assert.equal((await run({ body: body({ Email: "other@example.com" }) })).status, 429);
});

test("a provider failure is a 502 with the provider's reason", async () => {
  const r = await run({ body: body({ eventId: "ev-fail" }) }, { send: async () => { throw new Error("SMTP: 535 5.7.8 Username and Password not accepted"); } });
  assert.equal(r.status, 502);
  assert.equal(r.body.status, "FAILED");
  assert.match(r.body.error, /535/);
  // A failed send can be retried with the same eventId.
  assert.equal(kv.has("notify:sent:ev-fail"), false);
});

test("GET is 405, bad JSON is 400", async () => {
  assert.equal((await run({ method: "GET" })).status, 405);
  assert.equal((await run({ body: "{not json" })).status, 400);
});

test("the resume function routes /api/notify (both URL forms) to notify, and nothing else", async () => {
  assert.equal(isNotifyRequest({ url: "/api/notify" }), true);
  assert.equal(isNotifyRequest({ url: "/api/resume?route=notify" }), true);
  assert.equal(isNotifyRequest({ url: "/cart/resume?sessionId=x" }), false);
  // Through the real resume export: no cookie, wrong secret -> notify's own 401 (not the sign-in gate, not the page).
  const r = await run({ headers: { authorization: "Bearer wrong" }, body: body() }, null, resume);
  assert.equal(r.status, 401);
  assert.equal(r.body.error, "unauthorized");
});

test("the MIME message keeps headers on one line and base64-encodes the bodies", () => {
  const m = buildMessage({ from: "me@gmail.com", to: "you@example.com\r\nBcc: x@y.com", subject: "Hi\r\nBcc: x", text: "テスト", html: "<p>x</p>" });
  assert.ok(!/\r\nBcc:/i.test(m));
  assert.match(m, /Content-Transfer-Encoding: base64/);
  assert.ok(m.includes(Buffer.from("テスト").toString("base64")));
});

test("sendGmail speaks SMTP: EHLO, AUTH PLAIN, MAIL, RCPT, DATA", async () => {
  process.env.GMAIL_USER = "sender@gmail.com";
  process.env.GMAIL_APP_PASSWORD = "app-pass";
  const written = [];
  const socket = new EventEmitter();
  socket.setEncoding = () => {};
  socket.setTimeout = () => {};
  socket.destroy = () => {};
  const reply = (s) => setImmediate(() => socket.emit("data", s));
  socket.write = (s) => {
    written.push(s);
    if (s.startsWith("EHLO")) reply("250-smtp.gmail.com\r\n250-AUTH PLAIN\r\n250 SMTPUTF8\r\n");
    else if (s.startsWith("AUTH")) reply("235 2.7.0 Accepted\r\n");
    else if (s.startsWith("MAIL") || s.startsWith("RCPT")) reply("250 2.1.0 OK\r\n");
    else if (s.startsWith("DATA")) reply("354 Go ahead\r\n");
    else if (s.endsWith("\r\n.\r\n")) reply("250 2.0.0 OK 123 - gsmtp\r\n");
  };
  socket.end = (s) => written.push(s);
  const p = sendGmail({ to: "demo@example.com", subject: "s", text: "t", html: "<p>h</p>" }, { connectFn: () => { reply("220 smtp.gmail.com ESMTP\r\n"); return socket; } });
  assert.equal(await p, "250 2.0.0 OK 123 - gsmtp");
  assert.deepEqual(written.slice(0, 2), ["EHLO recart\r\n", `AUTH PLAIN ${Buffer.from("\0sender@gmail.com\0app-pass").toString("base64")}\r\n`]);
  assert.equal(written[2], "MAIL FROM:<sender@gmail.com>\r\n");
  assert.equal(written[3], "RCPT TO:<demo@example.com>\r\n");
});

test("sendGmail rejects with the server's reason on a bad password", async () => {
  const socket = new EventEmitter();
  Object.assign(socket, { setEncoding() {}, setTimeout() {}, destroy() {}, end() {} });
  const reply = (s) => setImmediate(() => socket.emit("data", s));
  socket.write = (s) => {
    if (s.startsWith("EHLO")) reply("250 smtp.gmail.com\r\n");
    else if (s.startsWith("AUTH")) reply("535-5.7.8 Username and Password not accepted.\r\n535 5.7.8 Learn more\r\n");
  };
  await assert.rejects(sendGmail({ to: "a@b.com", subject: "s", text: "t", html: "h" }, { connectFn: () => { reply("220 hi\r\n"); return socket; } }), /535 5\.7\.8/);
});
