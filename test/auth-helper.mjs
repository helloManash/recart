// Test-only: a fake Cognito pool (own RSA key) so tests can mint ID tokens the real verifier accepts.
import { generateKeyPairSync, createSign } from "node:crypto";
import { __setJwksForTests } from "../api/_lib/auth.js";

process.env.COGNITO_REGION = "ap-south-1";
process.env.COGNITO_USER_POOL_ID = "ap-south-1_TestPool1";
process.env.COGNITO_CLIENT_ID = "testclient0000000000abcd";
process.env.AUTH_REQUIRED_GROUP = "recart-testers";
export const ISSUER = "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TestPool1";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
__setJwksForTests([{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }], ISSUER);

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
export function mint(overrides = {}, { key = privateKey, kid = "k1" } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: "u-1", email: "hanako@example.com", name: "Hanako", iss: ISSUER, aud: process.env.COGNITO_CLIENT_ID, token_use: "id", iat: now, exp: now + 3600, "cognito:groups": ["recart-testers"], ...overrides };
  const head = b64({ alg: "RS256", kid, typ: "JWT" });
  const body = b64(claims);
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key).toString("base64url");
  return `${head}.${body}.${sig}`;
}
export const otherKey = other.privateKey;
export const authCookie = (t = mint()) => `recart_id=${t}`;
