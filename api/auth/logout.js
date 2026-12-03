// POST /api/auth/logout -> revoke the refresh token at Cognito and clear both cookies.
import { cognito, cookie, parseCookies, ID_COOKIE, REFRESH_COOKIE } from "../_lib/auth.js";
import { json, sameOrigin } from "../_lib/store.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
  const rt = parseCookies(req.headers.cookie)[REFRESH_COOKIE];
  if (rt) await cognito("RevokeToken", { Token: rt }).catch(() => null);
  res.setHeader("set-cookie", [cookie(ID_COOKIE, "", { maxAge: 0 }), cookie(REFRESH_COOKIE, "", { maxAge: 0, path: "/api/auth", sameSite: "Strict" })]);
  return json(res, 200, { ok: true });
}
