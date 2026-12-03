// Tiny Upstash Redis client over its REST API (no dependencies), plus shared helpers.
// Vercel sets KV_REST_API_URL / KV_REST_API_TOKEN (or UPSTASH_REDIS_REST_*) when an Upstash Redis
// store is connected to the project. Without them, the functions still work but store nothing.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
export const dbConnected = Boolean(URL_ && TOKEN);
const TTL_SECONDS = 7 * 24 * 3600;

async function redis(...command) {
  if (!dbConnected) return null;
  const r = await fetch(URL_, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(command) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new Error(`Redis ${r.status}: ${data.error || "error"}`);
  return data.result;
}

export async function getJson(key) {
  const v = await redis("GET", key);
  return v ? JSON.parse(v) : null;
}
export async function putJson(key, value, { keep = false } = {}) {
  if (keep) await redis("SET", key, JSON.stringify(value));
  else await redis("SET", key, JSON.stringify(value), "EX", TTL_SECONDS);
}
export async function pushEvent(event) {
  await redis("LPUSH", "events", JSON.stringify(event));
  await redis("LTRIM", "events", 0, 199);
}
export async function recentEvents(n = 50) {
  const list = (await redis("LRANGE", "events", 0, n - 1)) || [];
  return list.map((s) => JSON.parse(s));
}

// Counter with an optional expiry (seconds; 0 = never expires). Returns the new value, or null without a DB.
export async function incr(key, ttlSeconds = 0) {
  const n = await redis("INCR", key);
  if (n === 1 && ttlSeconds > 0) await redis("EXPIRE", key, ttlSeconds);
  return n;
}
export async function decr(key) {
  return redis("DECR", key);
}
export async function getNumber(key) {
  return Number((await redis("GET", key)) || 0);
}
export async function del(...keys) {
  if (keys.length) await redis("DEL", ...keys);
}
export async function pushList(key, value, keep = 50, ttlSeconds = 0) {
  await redis("LPUSH", key, JSON.stringify(value));
  await redis("LTRIM", key, 0, keep - 1);
  if (ttlSeconds > 0) await redis("EXPIRE", key, ttlSeconds);
}
export async function readList(key, n = 50) {
  return ((await redis("LRANGE", key, 0, n - 1)) || []).map((s) => JSON.parse(s));
}

// Limits for CART_DROP events, from Vercel environment variables.
export function eventLimits() {
  const max = Number.parseInt(process.env.MAX_EVENTS_PER_CUSTOMER ?? "4", 10);
  const hours = Number.parseFloat(process.env.EVENT_LIMIT_WINDOW_HOURS ?? "0");
  return { maxEventsPerCustomer: Number.isFinite(max) && max >= 0 ? max : 4, windowHours: Number.isFinite(hours) && hours > 0 ? hours : 0 };
}
export const maskPhone = (p) => (p ? p.slice(0, 4) + "…" + p.slice(-2) : "");

export async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

const clip = (v, n = 100) => String(v ?? "").slice(0, n);
const int = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
const PHONE = /^\+[1-9]\d{6,14}$/;

// Keeps only the fields we expect, with sane sizes.
export function cleanSession(b) {
  const phone = clip(b?.customer?.phoneNumber, 20).replace(/[\s-]/g, "");
  return {
    sessionId: clip(b?.sessionId, 80),
    consent: b?.consent ? Object.fromEntries(["marketingContact", "email", "sms", "voiceCalls", "alexaNotifications"].map((k) => [k, Boolean(b.consent[k])])) : null,
    customer: { id: clip(b?.customer?.id, 60), name: clip(b?.customer?.name, 60), phoneNumber: PHONE.test(phone) ? phone : "", locale: clip(b?.customer?.locale || "en-US", 10) },
    cart: {
      items: (Array.isArray(b?.cart?.items) ? b.cart.items : []).slice(0, 20).map((i) => ({ asin: clip(i.asin, 20), title: clip(i.title, 120), quantity: int(i.quantity), amount: int(i.amount) })),
      total: { amount: int(b?.cart?.total?.amount), currency: clip(b?.cart?.total?.currency || "JPY", 3) },
    },
    pointsAccounts: (Array.isArray(b?.pointsAccounts) ? b.pointsAccounts : []).slice(0, 10).map((a) => ({
      programName: clip(a.programName, 40),
      available: int(a.available),
      yenPerPoint: Number(a.yenPerPoint) > 0 && Number(a.yenPerPoint) <= 10 ? Number(a.yenPerPoint) : 1,
      ...(a.expiresAt && !Number.isNaN(Date.parse(a.expiresAt)) ? { expiresAt: new Date(a.expiresAt).toISOString() } : {}),
    })),
    points: b?.points ? { programName: clip(b.points.programName, 40), available: int(b.points.available), value: { amount: int(b.points.value?.amount), currency: clip(b.points.value?.currency || "JPY", 3) } } : null,
  };
}

export function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}
export function sameOrigin(req) {
  const origin = req.headers.origin;
  return !origin || origin === `https://${req.headers.host}`;
}
