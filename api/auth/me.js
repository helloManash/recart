// GET /api/auth/me -> the signed-in tester (phone = the number ReCart calls), or 401.
import { withAuth } from "../_lib/auth.js";
import { json } from "../_lib/store.js";
import { callNumber } from "../_lib/profile.js";

export default withAuth(async (req, res) => json(res, 200, { user: { name: req.user.name, email: req.user.email, phone: await callNumber(req.user) } }));
