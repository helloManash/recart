// Claude on Bedrock from a Vercel function, with no stored AWS keys:
// Vercel gives each request a short-lived OIDC token; AWS STS swaps it for 15-minute credentials of the
// role AWS_ROLE_ARN, which can only call Claude Haiku 4.5. Any failure returns null so callers fall back.
import { createHash, createHmac } from "node:crypto";

const REGION = process.env.BEDROCK_REGION || "us-east-1"; // not AWS_REGION: Vercel sets that to the function region
const ROLE = process.env.AWS_ROLE_ARN || "";
const MODEL = process.env.BEDROCK_MODEL_ID || "us.anthropic.claude-haiku-4-5-20251001-v1:0";
const sha256Hex = (d) => createHash("sha256").update(d).digest("hex");
const hmac = (k, d) => createHmac("sha256", k).update(d).digest();
const rfc3986 = (v) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export const bedrockConfigured = () => Boolean(ROLE);

function sign({ method, host, path, body, service, creds }) {
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);
  const headers = { "content-type": "application/json", host, "x-amz-date": amzDate, "x-amz-content-sha256": payloadHash, "x-amz-security-token": creds.sessionToken };
  const names = Object.keys(headers).sort();
  const canonical = [method, path.split("/").map(rfc3986).join("/"), "", names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const scope = `${dateStamp}/${REGION}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${creds.secretAccessKey}`, dateStamp), REGION), service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  delete headers.host;
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

let cached = null;
// A brand-new Vercel token is sometimes rejected by STS for a second or two; wait and retry once.
async function credentials(oidcToken) {
  try {
    return await assume(oidcToken);
  } catch (error) {
    if (!/could not be validated/.test(error.message)) throw error;
    await new Promise((r) => setTimeout(r, 2500));
    return assume(oidcToken);
  }
}
async function assume(oidcToken) {
  if (cached && cached.expires - Date.now() > 60000) return cached;
  const q = new URLSearchParams({ Action: "AssumeRoleWithWebIdentity", Version: "2011-06-15", RoleArn: ROLE, RoleSessionName: "recart-vercel", WebIdentityToken: oidcToken, DurationSeconds: "900" });
  const r = await fetch(`https://sts.${REGION}.amazonaws.com/?${q}`, { signal: AbortSignal.timeout(5000) });
  const xml = await r.text();
  if (!r.ok) {
    let claims = "";
    try {
      const c = JSON.parse(Buffer.from(oidcToken.split(".")[1], "base64url").toString());
      const h = JSON.parse(Buffer.from(oidcToken.split(".")[0], "base64url").toString());
      claims = ` [kid=${h.kid} alg=${h.alg} iat_ago=${Math.round(Date.now() / 1000 - c.iat)}s nbf_ago=${c.nbf ? Math.round(Date.now() / 1000 - c.nbf) : "-"}s iss=${c.iss} aud=${c.aud} sub=${c.sub} exp_in=${Math.round(c.exp - Date.now() / 1000)}s]`;
    } catch {}
    throw new Error(`STS ${r.status}: ${(xml.match(/<Message>([^<]*)/) || [])[1] || "error"}${claims}`);
  }
  const tag = (t) => (xml.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1];
  cached = { accessKeyId: tag("AccessKeyId"), secretAccessKey: tag("SecretAccessKey"), sessionToken: tag("SessionToken"), expires: Date.parse(tag("Expiration")) };
  return cached;
}

// One short completion. Returns { text } or { error } (never throws).
export async function claude({ system, prompt, oidcToken, maxTokens = 200 }) {
  try {
    if (!ROLE) return { error: "AWS_ROLE_ARN not set" };
    const token = oidcToken || process.env.VERCEL_OIDC_TOKEN;
    const from = oidcToken ? "header" : "env";
    if (!token) return { error: "no Vercel OIDC token" };
    const creds = await credentials(token);
    const host = `bedrock-runtime.${REGION}.amazonaws.com`;
    const path = `/model/${encodeURIComponent(MODEL)}/converse`; // as sent; SigV4 encodes it once more
    const body = JSON.stringify({ system: [{ text: system }], messages: [{ role: "user", content: [{ text: prompt }] }], inferenceConfig: { maxTokens, temperature: 0.3 } });
    const r = await fetch(`https://${host}${path}`, { method: "POST", headers: sign({ method: "POST", host, path, body, service: "bedrock", creds }), body, signal: AbortSignal.timeout(8000) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { error: `Bedrock ${r.status}: ${String(data.message || "").slice(0, 150)}` };
    const text = (data.output?.message?.content || []).map((c) => c.text || "").join("").trim();
    return text ? { text, model: MODEL } : { error: "empty reply" };
  } catch (error) {
    return { error: String(error.message || error).slice(0, 400) };
  }
}
