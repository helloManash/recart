// POST /api/notify: the voice backend asks ReCart to email the customer their signed cart link.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

process.env.KV_REST_API_URL = "https://kv.example.test";
process.env.KV_REST_API_TOKEN = "test";
process.env.NOTIFY_API_SECRET = "notify-secret-only-for-tests";
process.env.NOTIFY_ALLOWED_EMAILS = "demo@example.com, Other@Example.com";
process.env.NOTIFY_MAX_PER_HOUR = "3";
process.env.NOTIFY_ALLOWED_NUMBERS = "+91 00000 00001, +910000000002";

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
const { sendTwilio } = await import("../api/_lib/twilio.js");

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

// ---------- WhatsApp and text message (channel "whatsapp" / "sms", through Twilio) ----------

const messages = [];
const fakeMessage = async (m) => { messages.push(m); return { channel: m.channel, messageSid: `SM${messages.length}`, providerStatus: "queued" }; };
const withMessage = { send: fakeSend, sendMessage: fakeMessage };

test("channel whatsapp sends the text and the link to MobileNumber, not by email", async () => {
  const emails = sent.length;
  const r = await run({ body: body({ channel: "whatsapp", eventId: "ev-wa-1" }) }, withMessage);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "SENT");
  assert.equal(r.body.channel, "whatsapp");
  assert.equal(r.body.to, "+9100****001");
  assert.equal(r.body.messageSid, "SM1");
  assert.equal(sent.length, emails);
  assert.equal(messages.at(-1).channel, "whatsapp");
  assert.equal(messages.at(-1).to, "+910000000001");
  assert.equal(messages.at(-1).body, `Here is your new cart link\n${LINK}\nThank you for shopping with us.`);
});

test("the voice backend's own casing works (TExt, MobileNumber, channel WhatsApp), with no Email", async () => {
  const r = await run({ body: { TExt: "here is your new cart link", link: LINK, MobileNumber: "+910000000002", channel: "WhatsApp" } }, withMessage);
  assert.equal(r.status, 200);
  assert.equal(messages.at(-1).to, "+910000000002");
  assert.match(messages.at(-1).body, /^here is your new cart link\n/);
});

test("channel sms sends a text message; an unknown channel is 400", async () => {
  const r = await run({ body: body({ channel: "sms" }) }, withMessage);
  assert.equal(r.status, 200);
  assert.equal(messages.at(-1).channel, "sms");
  assert.equal((await run({ body: body({ channel: "pigeon" }) }, withMessage)).status, 400);
});

test("the phone must be valid and in NOTIFY_ALLOWED_NUMBERS; the link rule still applies", async () => {
  const before = messages.length;
  assert.equal((await run({ body: body({ channel: "whatsapp", MobileNumber: undefined }) }, withMessage)).status, 400);
  assert.equal((await run({ body: body({ channel: "whatsapp", MobileNumber: "07000000001" }) }, withMessage)).status, 400);
  assert.equal((await run({ body: body({ channel: "whatsapp", MobileNumber: "+919999999999" }) }, withMessage)).status, 403);
  assert.equal((await run({ body: body({ channel: "whatsapp", link: "https://evil.example/cart/resume" }) }, withMessage)).status, 400);
  assert.equal(messages.length, before);
});

test("the same eventId sends once per channel: email and WhatsApp each go out once", async () => {
  assert.equal((await run({ body: body({ eventId: "ev-both" }) }, withMessage)).body.status, "SENT");
  assert.equal((await run({ body: body({ eventId: "ev-both", channel: "whatsapp" }) }, withMessage)).body.status, "SENT");
  const again = await run({ body: body({ eventId: "ev-both", channel: "whatsapp" }) }, withMessage);
  assert.equal(again.body.status, "ALREADY_SENT");
  assert.equal(again.body.channel, "whatsapp");
});

test("more than NOTIFY_MAX_PER_HOUR messages to one phone is 429", async () => {
  kv.delete("notify:count:+910000000002");
  for (let i = 0; i < 3; i++) assert.equal((await run({ body: body({ channel: "whatsapp", MobileNumber: "+910000000002" }) }, withMessage)).status, 200);
  assert.equal((await run({ body: body({ channel: "whatsapp", MobileNumber: "+910000000002" }) }, withMessage)).status, 429);
});

test("a Twilio failure is a 502 with Twilio's reason, and can be retried", async () => {
  kv.delete("notify:count:+910000000001");
  const fail = { send: fakeSend, sendMessage: async () => { throw new Error("Twilio 400, code 63015: not joined"); } };
  const r = await run({ body: body({ channel: "whatsapp", eventId: "ev-wa-fail" }) }, fail);
  assert.equal(r.status, 502);
  assert.match(r.body.error, /63015/);
  assert.equal(kv.has("notify:sent:whatsapp:ev-wa-fail"), false);
});

test("sendTwilio posts the WhatsApp message with the API key, and falls back to a text message when asked", async () => {
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: "ACtest", TWILIO_API_KEY_SID: "SKtest", TWILIO_API_KEY_SECRET: "secret-test", TWILIO_WHATSAPP_FROM: "whatsapp:+14155238886", TWILIO_SMS_FROM: "+15005550006" });
  const calls = [];
  const reply = (status, json) => ({ ok: status < 300, status, json: async () => json });
  const ok = async (url, init) => { calls.push({ url, init, form: Object.fromEntries(new URLSearchParams(init.body)) }); return reply(201, { sid: "SMx", status: "queued" }); };
  assert.deepEqual(await sendTwilio({ channel: "whatsapp", to: "+910000000001", body: "hi" }, { fetchFn: ok }), { channel: "whatsapp", messageSid: "SMx", providerStatus: "queued" });
  assert.equal(calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json");
  assert.deepEqual(calls[0].form, { To: "whatsapp:+910000000001", From: "whatsapp:+14155238886", Body: "hi" });
  assert.equal(calls[0].init.headers.authorization, `Basic ${Buffer.from("SKtest:secret-test").toString("base64")}`);

  let n = 0;
  const waFails = async (url, init) => (n++ === 0 ? reply(400, { code: 63015, message: "not joined" }) : ok(url, init));
  await assert.rejects(sendTwilio({ channel: "whatsapp", to: "+910000000001", body: "hi" }, { fetchFn: waFails }), /code 63015/);
  n = 0;
  process.env.NOTIFY_SMS_FALLBACK = "1";
  const r = await sendTwilio({ channel: "whatsapp", to: "+910000000001", body: "hi" }, { fetchFn: waFails });
  assert.equal(r.channel, "sms");
  assert.equal(r.fellBackFrom, "whatsapp");
  assert.equal(calls.at(-1).form.From, "+15005550006");
  delete process.env.NOTIFY_SMS_FALLBACK;
});

test("sendTwilio refuses to call Twilio when settings are missing", async () => {
  const saved = process.env.TWILIO_API_KEY_SECRET;
  delete process.env.TWILIO_API_KEY_SECRET;
  await assert.rejects(sendTwilio({ channel: "whatsapp", to: "+910000000001", body: "hi" }, { fetchFn: async () => assert.fail("must not call Twilio") }), /settings are missing/);
  process.env.TWILIO_API_KEY_SECRET = saved;
});

test("short links: exactly https://voice-automation-workflow.vercel.app/r/<10 letters or digits>", async () => {
  const SHORT = "https://voice-automation-workflow.vercel.app/r/aB3dE5gH9k";
  assert.equal(allowedLink(SHORT), true);
  assert.equal(allowedLink("https://voice-automation-workflow.vercel.app/r/abc"), false);
  assert.equal(allowedLink(SHORT.replace("https:", "http:")), false);
  assert.equal(allowedLink(SHORT.replace("voice-automation-workflow.vercel.app", "evil.example")), false);
  assert.equal(allowedLink(SHORT.replace("voice-automation-workflow.vercel.app", "agentic-amazon-recart.vercel.app")), false);
  for (const bad of [SHORT + "?x=1", SHORT + "#x", SHORT + "/", SHORT + "1", "https://voice-automation-workflow.vercel.app:8443/r/aB3dE5gH9k",
    "https://u:p@voice-automation-workflow.vercel.app/r/aB3dE5gH9k", "https://voice-automation-workflow.vercel.app/r/aB3dE5gH9-"]) {
    assert.equal(allowedLink(bad), false, bad);
  }
  assert.equal(allowedLink(LINK), true, "the /cart/resume rule still holds");
});
