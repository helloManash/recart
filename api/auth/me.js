// GET /api/auth/me -> the signed-in tester, or 401.
import { withAuth } from "../_lib/auth.js";
import { json } from "../_lib/store.js";

export default withAuth(async (req, res) => json(res, 200, { user: { name: req.user.name, email: req.user.email, phone: req.user.phone } }));
