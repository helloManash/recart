// /api/account: the signed-in tester's account details, and the mobile number ReCart calls.
//   GET     -> { name, email, phone, phoneSource: "saved" | "sign-in" | null, callsAllowed }
//   POST    { phone } -> save a new number (E.164, or a 10-digit Indian / 0-prefixed Japanese number)
//   DELETE  -> remove the saved number (falls back to the one on the sign-in account)
import { withAuth, normaliseLogin } from "./_lib/auth.js";
import { json, sameOrigin, readBody, dbConnected } from "./_lib/store.js";
import { getProfile, saveProfile, allowedPhones } from "./_lib/profile.js";

async function view(user) {
  const saved = (await getProfile(user.sub)).phone || null;
  const phone = saved || user.phone || null;
  return { name: user.name, email: user.email, phone, phoneSource: saved ? "saved" : phone ? "sign-in" : null, callsAllowed: Boolean(phone && (saved || allowedPhones().includes(phone))), stored: dbConnected };
}

async function handler(req, res) {
  try {
    if (req.method === "GET") return json(res, 200, await view(req.user));
    if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
    if (req.method === "POST") {
      const body = await readBody(req);
      const raw = String(body.phone || "");
      const phone = raw.includes("@") ? "" : normaliseLogin(raw);
      if (!phone) return json(res, 400, { error: "Enter a valid mobile number, for example +91 98765 43210 or 090-1234-5678." });
      await saveProfile(req.user.sub, { phone });
      return json(res, 200, await view(req.user));
    }
    if (req.method === "DELETE") {
      await saveProfile(req.user.sub, { phone: null });
      return json(res, 200, await view(req.user));
    }
    return json(res, 405, { error: "GET, POST or DELETE" });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}

export default withAuth(handler);
