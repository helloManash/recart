// Minimal AWS request signing (Signature Version 4) and credential loading, with no dependencies.
// The dev desktop only has AWS CLI v1, which has no Bedrock commands, so the app signs its own calls.
// Credentials are read, never logged or returned to any client.

import { createHash, createHmac } from "node:crypto";
import { readFileSync, existsSync, statSync } from "node:fs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

// RFC 3986 encoding, as SigV4 requires (encodeURIComponent leaves !'()* alone).
export function rfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function signingKey(secretAccessKey, dateStamp, region, service) {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

// Signs a request and returns the headers to send. `path` must already be URI-encoded once
// (as it goes on the wire); non-S3 services sign each segment encoded a second time.
export function signRequest({ method, host, path, query = "", headers = {}, body = "", region, service, credentials, now = new Date() }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ""); // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const allHeaders = { ...headers, host, "x-amz-date": amzDate, "x-amz-content-sha256": payloadHash };
  if (credentials.sessionToken) allHeaders["x-amz-security-token"] = credentials.sessionToken;

  const lowerHeaders = Object.fromEntries(Object.entries(allHeaders).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")]));
  const signedHeaderNames = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${lowerHeaders[name]}\n`).join("");
  const signedHeaders = signedHeaderNames.join(";");
  const canonicalUri = path.split("/").map((segment) => rfc3986(segment)).join("/") || "/";

  const canonicalRequest = [method, canonicalUri, query, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signature = createHmac("sha256", signingKey(credentials.secretAccessKey, dateStamp, region, service))
    .update(stringToSign)
    .digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const out = { ...allHeaders, authorization };
  delete out.host; // fetch sets Host itself
  return out;
}

function parseIni(text) {
  const sections = {};
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = line.match(/^\[(.+)\]$/);
    if (header) {
      current = header[1].trim();
      sections[current] = sections[current] || {};
      continue;
    }
    const eq = line.indexOf("=");
    if (current && eq > 0) sections[current][line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return sections;
}

function runCredentialProcess(command, timeoutMs = 15000) {
  // Split on spaces, honouring simple double quotes. Run without a shell.
  const parts = command.match(/"[^"]*"|\S+/g)?.map((p) => p.replace(/^"|"$/g, "")) || [];
  return new Promise((resolve, reject) => {
    execFile(parts[0], parts.slice(1), { timeout: timeoutMs }, (error, stdout) => {
      if (error) return reject(new Error(`credential_process failed: ${error.message}`));
      try {
        const data = JSON.parse(stdout);
        resolve({ accessKeyId: data.AccessKeyId, secretAccessKey: data.SecretAccessKey, sessionToken: data.SessionToken, expiration: data.Expiration });
      } catch {
        reject(new Error("credential_process returned invalid JSON"));
      }
    });
  });
}

let cached = null;

// Order: environment variables, then the named (or default) profile in the shared credentials file,
// then credential_process in the config file (how `ada` profiles usually work).
export async function loadCredentials(profile = "") {
  // Credentials from a file are re-read whenever the file changes (short-lived role sessions get refreshed in place).
  if (cached?.file) {
    let mtime = 0;
    try {
      mtime = statSync(cached.file).mtimeMs;
    } catch {
      /* file gone: reload below */
    }
    if (mtime !== cached.mtimeMs) cached = null;
  }
  if (cached && (!cached.expiration || Date.parse(cached.expiration) - Date.now() > 5 * 60 * 1000)) return cached;

  const env = process.env;
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    cached = { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN || "" };
    return cached;
  }
  const name = profile || env.AWS_PROFILE || "default";
  const credentialsFile = env.AWS_SHARED_CREDENTIALS_FILE || join(homedir(), ".aws", "credentials");
  if (existsSync(credentialsFile)) {
    const section = parseIni(readFileSync(credentialsFile, "utf8"))[name];
    if (section?.aws_access_key_id && section?.aws_secret_access_key) {
      cached = {
        accessKeyId: section.aws_access_key_id,
        secretAccessKey: section.aws_secret_access_key,
        sessionToken: section.aws_session_token || "",
        file: credentialsFile,
        mtimeMs: statSync(credentialsFile).mtimeMs,
      };
      return cached;
    }
  }
  const configFile = env.AWS_CONFIG_FILE || join(homedir(), ".aws", "config");
  if (existsSync(configFile)) {
    const sections = parseIni(readFileSync(configFile, "utf8"));
    const section = sections[name === "default" ? "default" : `profile ${name}`];
    if (section?.credential_process) {
      cached = await runCredentialProcess(section.credential_process);
      return cached;
    }
  }
  return null;
}

export function clearCredentialCache() {
  cached = null;
}

// POST a JSON body to an AWS JSON API and return the raw Response.
export async function awsPost({ url, body, region, service, credentials, timeoutMs = 12000, accept = "application/json" }) {
  const target = new URL(url);
  const payload = JSON.stringify(body);
  const headers = signRequest({
    method: "POST",
    host: target.host,
    path: target.pathname,
    headers: { "content-type": "application/json", accept },
    body: payload,
    region,
    service,
    credentials,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(target, { method: "POST", headers, body: payload, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
