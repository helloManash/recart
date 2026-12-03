// Sign-in for the ReCart demo, backed by an Amazon Cognito user pool (no passwords are stored or checked here).
// Cognito checks the password and issues signed tokens; this file only verifies those tokens
// (RS256 against the pool's published keys, issuer, audience, expiry, token use, group) with Web Crypto,
// so the same code runs in Vercel Routing Middleware (edge) and in the Node functions.
//
// Settings (Vercel env): COGNITO_REGION, COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID, AUTH_REQUIRED_GROUP.
// If any is missing, every check fails, so a misconfigured deploy is locked rather than open.

export const ID_COOKIE = "recart_id";
export const REFRESH_COOKIE = "recart_rt";

export function authConfig() {
  const region = process.env.COGNITO_REGION || "";
  const poolId = process.env.COGNITO_USER_POOL_ID || "";
  const clientId = process.env.COGNITO_CLIENT_ID || "";
  const group = process.env.AUTH_REQUIRED_GROUP || "recart-testers";
  const ok = /^[a-z]{2}-[a-z]+-\d$/.test(region) && /^[a-z]{2}-[a-z]+-\d_[A-Za-z0-9]+$/.test(poolId) && /^[a-z0-9]{20,40}$/.test(clientId);
  return { ok, region, poolId, clientId, group, issuer: `https://cognito-idp.${region}.amazonaws.com/${poolId}` };
}

// ---------- JWKS (the pool's public keys), cached for an hour ----------
let jwksCache = { at: 0, keys: null, issuer: "", forcedAt: 0 };
export function __setJwksForTests(keys, issuer) { jwksCache = { at: Date.now() + 86400_000, keys, issuer, forcedAt: Date.now() + 86400_000 }; }
async function jwks(cfg, force = false) {
  // A token with an unknown key id may mean Cognito rotated keys: re-fetch, but at most once a minute,
  // so forged tokens can't make us fetch on every request.
  if (force && Date.now() - jwksCache.forcedAt < 60_000) force = false;
  if (force) jwksCache.forcedAt = Date.now();
  if (!force && jwksCache.keys && jwksCache.issuer === cfg.issuer && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const r = await fetch(`${cfg.issuer}/.well-known/jwks.json`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error("could not load signing keys");
  const { keys } = await r.json();
  jwksCache = { ...jwksCache, at: Date.now(), keys, issuer: cfg.issuer };
  return keys;
}

const b64urlBytes = (s) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

// Returns the user ({ sub, email, name, groups }) or null. Never throws.
export async function verifyIdToken(token, now = Date.now()) {
  try {
    const cfg = authConfig();
    if (!cfg.ok || typeof token !== "string" || token.length > 8000) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = b64urlJson(parts[0]);
    if (header.alg !== "RS256" || !header.kid) return null;
    let jwk = (await jwks(cfg)).find((k) => k.kid === header.kid);
    if (!jwk) jwk = (await jwks(cfg, true)).find((k) => k.kid === header.kid); // key rotation
    if (!jwk || jwk.kty !== "RSA") return null;
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!valid) return null;
    const c = b64urlJson(parts[1]);
    const t = Math.floor(now / 1000);
    if (c.iss !== cfg.issuer || c.aud !== cfg.clientId || c.token_use !== "id") return null;
    if (typeof c.exp !== "number" || c.exp < t - 30) return null;
    if (typeof c.iat === "number" && c.iat > t + 300) return null;
    const groups = Array.isArray(c["cognito:groups"]) ? c["cognito:groups"] : [];
    if (!groups.includes(cfg.group)) return null; // signed in is not enough: must be one of the testers
    return { sub: c.sub, email: c.email, phone: c.phone_number || null, name: c.name || c.email, groups };
  } catch {
    return null;
  }
}

export function parseCookies(header = "") {
  const out = {};
  for (const part of String(header).split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function cookie(name, value, { maxAge, path = "/", sameSite = "Lax" } = {}) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${maxAge}`;
}

// Sign in with an email or a mobile number. Numbers become E.164: "+..." as typed,
// 10 digits = India (+91), 11 digits starting with 0 = Japan (+81). Returns "" if it is neither.
export function normaliseLogin(input) {
  const s = String(input || "").trim();
  if (s.includes("@")) return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) && s.length <= 120 ? s.toLowerCase() : "";
  const digits = s.replace(/[\s\-().]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0\d{10}$/.test(digits)) return `+81${digits.slice(1)}`;
  return "";
}

// Only same-site relative paths, so ?next= can't send people to another site.
export function safeNext(next) {
  const n = String(next || "");
  return /^\/(?![\/\\])[\w\-./?=&%#]*$/.test(n) && n.length < 300 ? n : "/store/";
}

// Cognito's public sign-in API (InitiateAuth / RevokeToken). No AWS keys: the app client has no secret.
export async function cognito(action, body) {
  const cfg = authConfig();
  if (!cfg.ok) return { ok: false, status: 503, data: { __type: "NotConfigured" } };
  const r = await fetch(`https://cognito-idp.${cfg.region}.amazonaws.com/`, {
    method: "POST",
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `AWSCognitoIdentityProviderService.${action}` },
    body: JSON.stringify({ ClientId: cfg.clientId, ...body }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data };
}

// Node functions: run the handler only for a signed-in tester; otherwise 401. The user is on req.user.
export function withAuth(handler) {
  return async (req, res) => {
    const user = await verifyIdToken(parseCookies(req.headers?.cookie)[ID_COOKIE]);
    if (!user) {
      res.statusCode = 401;
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      return res.end(JSON.stringify({ error: "Sign in required" }));
    }
    req.user = user;
    return handler(req, res);
  };
}
