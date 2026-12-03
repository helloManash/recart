// POST /api/auth/login {email (or mobile number), password} -> Cognito checks the password; we set HttpOnly cookies.
// After 5 failed tries for an email, that email is blocked for 15 minutes (on top of Cognito's own limits).
import { cognito, verifyIdToken, cookie, normaliseLogin, ID_COOKIE, REFRESH_COOKIE } from "../_lib/auth.js";
import { json, sameOrigin, readBody, incr, getNumber, del } from "../_lib/store.js";

const MAX_FAILS = 5, WINDOW = 900;

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
  try {
    const body = await readBody(req);
    const login = normaliseLogin(body.email ?? body.login);
    const password = String(body.password || "").slice(0, 256);
    if (!login || !password) return json(res, 400, { error: "Enter your email or mobile phone number, and your password." });
    const failKey = `login-fail:${login}`;
    if ((await getNumber(failKey)) >= MAX_FAILS) return json(res, 429, { error: "Too many attempts. Try again in 15 minutes." });

    const r = await cognito("InitiateAuth", { AuthFlow: "USER_PASSWORD_AUTH", AuthParameters: { USERNAME: login, PASSWORD: password } });
    const tokens = r.data.AuthenticationResult;
    const user = tokens ? await verifyIdToken(tokens.IdToken) : null;
    if (!r.ok || !user) {
      if (r.status === 503) return json(res, 503, { error: "Sign-in is not set up yet." });
      await incr(failKey, WINDOW);
      console.log(`login failed: ${r.data.__type || (tokens ? "not a tester" : r.status)}`);
      return json(res, 401, { error: "Your email or password is incorrect." });
    }
    await del(failKey);
    res.setHeader("set-cookie", [
      cookie(ID_COOKIE, tokens.IdToken, { maxAge: tokens.ExpiresIn || 3600 }),
      cookie(REFRESH_COOKIE, tokens.RefreshToken, { maxAge: 86400, path: "/api/auth", sameSite: "Strict" }),
    ]);
    return json(res, 200, { ok: true, user: { name: user.name, email: user.email, phone: user.phone } });
  } catch (error) {
    console.log("login error", String(error.message).slice(0, 120));
    return json(res, 500, { error: "Sign-in failed. Try again." });
  }
}
