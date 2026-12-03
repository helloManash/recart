// GET /api/auth/refresh?next=/path -> new ID token from the refresh cookie, then back to the page.
// The middleware sends people here when their 1-hour sign-in has run out.
import { cognito, verifyIdToken, cookie, parseCookies, safeNext, ID_COOKIE, REFRESH_COOKIE } from "../_lib/auth.js";

export default async function handler(req, res) {
  const q = new URL(req.url, "https://x").searchParams;
  const next = safeNext(q.get("next"));
  const check = q.get("check") === "1";
  const rt = parseCookies(req.headers.cookie)[REFRESH_COOKIE];
  let user = null, tokens = null;
  if (rt) {
    const r = await cognito("InitiateAuth", { AuthFlow: "REFRESH_TOKEN_AUTH", AuthParameters: { REFRESH_TOKEN: rt } }).catch(() => ({ data: {} }));
    tokens = r.data?.AuthenticationResult;
    user = tokens ? await verifyIdToken(tokens.IdToken) : null;
  }
  res.setHeader("cache-control", "no-store");
  if (check) {
    if (user) res.setHeader("set-cookie", cookie(ID_COOKIE, tokens.IdToken, { maxAge: tokens.ExpiresIn || 3600 }));
    res.statusCode = user ? 200 : 401;
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ ok: Boolean(user), next }));
  }
  if (user) {
    res.setHeader("set-cookie", cookie(ID_COOKIE, tokens.IdToken, { maxAge: tokens.ExpiresIn || 3600 }));
    res.statusCode = 302;
    res.setHeader("location", next);
  } else {
    res.setHeader("set-cookie", [cookie(ID_COOKIE, "", { maxAge: 0 }), cookie(REFRESH_COOKIE, "", { maxAge: 0, path: "/api/auth", sameSite: "Strict" })]);
    res.statusCode = 302;
    res.setHeader("location", `/signin.html?next=${encodeURIComponent(next)}`);
  }
  res.end();
}
