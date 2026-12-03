// The signed-in tester's saved settings (today: the mobile number ReCart calls), keyed by their Cognito user id.
import { getJson, putJson } from "./store.js";

export const allowedPhones = () => (process.env.ALLOWED_PHONES || "").split(",").map((s) => s.trim()).filter(Boolean);

export async function getProfile(sub) {
  return sub ? (await getJson(`profile:${sub}`)) || {} : {};
}
export async function saveProfile(sub, changes) {
  const next = { ...(await getProfile(sub)), ...changes, updatedAt: new Date().toISOString() };
  await putJson(`profile:${sub}`, next, { keep: true });
  return next;
}
// The number to call for this tester: the one saved on Your Account, else the one on their sign-in account.
// saved: true when it is their own saved number. A saved number is callable even if it isn't in
// ALLOWED_PHONES (manasdb's call, 3 Dec): only the 3 signed-in testers can save one, each only their own,
// and consent plus the per-number limit still apply.
export async function callTarget(user) {
  if (!user) return { phone: null, saved: false };
  const p = await getProfile(user.sub);
  return p.phone ? { phone: p.phone, saved: true } : { phone: user.phone || null, saved: false };
}
export async function callNumber(user) {
  return (await callTarget(user)).phone;
}
