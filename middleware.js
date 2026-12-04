// Vercel Routing Middleware: every page and API needs a signed-in ReCart tester (Cognito ID token in an HttpOnly cookie).
// Only the sign-in page, its script and styles, and the sign-in API are open. /api/notify is called server-to-server
// by the voice backend and checks its own Bearer secret (api/_lib/notify.js).
// Pages without a valid token go to /api/auth/refresh, which renews the token or sends them to sign in. APIs get 401.
import { verifyIdToken, parseCookies, safeNext, ID_COOKIE } from "./api/_lib/auth.js";

const OPEN = [/^\/signin\.html$/, /^\/js\/signin\.js$/, /^\/css\//, /^\/favicon\.ico$/, /^\/api\/auth\/(login|refresh|logout)$/, /^\/api\/notify$/];

export default async function middleware(request) {
  const url = new URL(request.url);
  // Already signed in (any tab: the cookie is shared): skip the sign-in page and go where they were going.
  if (url.pathname === "/signin.html") {
    const user = await verifyIdToken(parseCookies(request.headers.get("cookie") || "")[ID_COOKIE]);
    if (user) return new Response(null, { status: 302, headers: { location: safeNext(url.searchParams.get("next")), "cache-control": "no-store" } });
    return next();
  }
  if (OPEN.some((re) => re.test(url.pathname))) return next();
  const user = await verifyIdToken(parseCookies(request.headers.get("cookie") || "")[ID_COOKIE]);
  if (user) return next();
  if (url.pathname.startsWith("/api/")) {
    return new Response(JSON.stringify({ error: "Sign in required" }), { status: 401, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  const back = url.pathname + url.search;
  return new Response(null, { status: 302, headers: { location: `/api/auth/refresh?next=${encodeURIComponent(back)}`, "cache-control": "no-store" } });
}

// Same as next() from @vercel/functions: let the request continue.
function next() {
  return new Response(null, { headers: { "x-middleware-next": "1" } });
}
