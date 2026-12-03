// Sign-in gate: only valid Cognito ID tokens for the recart-testers group get through.
import test from "node:test";
import assert from "node:assert/strict";
import { mint, otherKey, authCookie } from "./auth-helper.mjs";
const { verifyIdToken, safeNext, withAuth } = await import("../api/_lib/auth.js");
const { default: middleware } = await import("../middleware.js");
const { default: events } = await import("../api/events.js");

test("a valid tester token is accepted", async () => {
  const u = await verifyIdToken(mint());
  assert.equal(u.email, "hanako@example.com");
});

test("bad tokens are rejected", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const t of [
    undefined, "", "abc", "a.b.c",
    mint({}, { key: otherKey }),                 // signed by someone else
    mint({}, { kid: "unknown" }),                // unknown key
    mint({ exp: now - 120 }),                    // expired
    mint({ aud: "someoneelse00000000000" }),     // other app
    mint({ iss: "https://evil.example/pool" }),  // other issuer
    mint({ token_use: "access" }),               // not an ID token
    mint({ "cognito:groups": [] }),              // signed in but not a tester
  ]) assert.equal(await verifyIdToken(t), null, String(t).slice(0, 40));
  const [h, , s] = mint().split(".");
  const forged = Buffer.from(JSON.stringify({ sub: "x", email: "evil@x", iss: "x" })).toString("base64url");
  assert.equal(await verifyIdToken(`${h}.${forged}.${s}`), null);
  const none = `${Buffer.from('{"alg":"none","kid":"k1"}').toString("base64url")}.${mint().split(".")[1]}.`;
  assert.equal(await verifyIdToken(none), null);
});

test("missing Cognito settings lock everything", async () => {
  const saved = process.env.COGNITO_CLIENT_ID;
  delete process.env.COGNITO_CLIENT_ID;
  assert.equal(await verifyIdToken(mint()), null);
  process.env.COGNITO_CLIENT_ID = saved;
});

test("API handlers return 401 without a sign-in", async () => {
  const r = await new Promise((resolve) => {
    const res = { statusCode: 200, setHeader() {}, end(s) { resolve({ status: this.statusCode, body: JSON.parse(s) }); } };
    events({ method: "GET", url: "/api/events", headers: { host: "recart.test" } }, res);
  });
  assert.equal(r.status, 401);
  let ran = false;
  await withAuth(() => { ran = true; })({ headers: { cookie: authCookie(mint({ "cognito:groups": ["other"] })) } }, { setHeader() {}, end() {} });
  assert.equal(ran, false);
});

test("middleware: pages redirect, APIs get 401, sign-in stays open, testers pass", async () => {
  // Plain object: Node's Request drops the Cookie header, the edge runtime keeps it.
  const req = (path, cookie) => ({ url: `https://recart.test${path}`, headers: new Map(cookie ? [["cookie", cookie]] : []) });
  let r = await middleware(req("/store/spc.html?x=1"));
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/api/auth/refresh?next=%2Fstore%2Fspc.html%3Fx%3D1");
  r = await middleware(req("/api/events"));
  assert.equal(r.status, 401);
  r = await middleware(req("/api/cart-drop"));
  assert.equal(r.status, 401);
  for (const open of ["/js/signin.js", "/css/store.css", "/api/auth/login", "/api/auth/refresh"]) {
    assert.equal((await middleware(req(open))).headers.get("x-middleware-next"), "1", open);
  }
  assert.equal((await middleware(req("/api/auth/me"))).status, 401);
  assert.equal((await middleware(req("/js/store.js"))).status, 302);
  r = await middleware(req("/store/", authCookie()));
  assert.equal(r.headers.get("x-middleware-next"), "1");
});

test("next= only allows paths on this site", () => {
  assert.equal(safeNext("/store/spc.html?p=1"), "/store/spc.html?p=1");
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", ""]) assert.equal(safeNext(bad), "/store/");
});

test("sign in with an email or a mobile number", async () => {
  const { normaliseLogin } = await import("../api/_lib/auth.js");
  assert.equal(normaliseLogin(" Hanako@Example.com "), "hanako@example.com");
  assert.equal(normaliseLogin("+91 86389 88338"), "+918638988338");
  assert.equal(normaliseLogin("8638988338"), "+918638988338");
  assert.equal(normaliseLogin("090-0000-0003"), "+819000000003");
  for (const bad of ["", "hanako", "12345", "+0123456789", "a@b", "1234567890123456789"]) assert.equal(normaliseLogin(bad), "", bad);
});

test("sign-in page: shown when signed out, skipped when already signed in", async () => {
  const req = (path, cookie) => ({ url: `https://recart.test${path}`, headers: new Map(cookie ? [["cookie", cookie]] : []) });
  assert.equal((await middleware(req("/signin.html?next=%2Fstore%2F"))).headers.get("x-middleware-next"), "1");
  const r = await middleware(req("/signin.html?next=%2Fstore%2Fcart.html", authCookie()));
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/store/cart.html");
  assert.equal((await middleware(req("/signin.html?next=//evil.example", authCookie()))).headers.get("location"), "/store/");
});
