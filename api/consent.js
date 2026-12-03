// Contact consent, saved per enrolled points account.
// POST    { customerId, program, consent, ... }: saved when the shopper enrolls that account.
// DELETE  { customerId, program }: removed when they un-enroll it. When no enrolled account is left,
//         the customer's consent record and its history are deleted.
// GET     ?customerId=: the current consent (allowed if any enrolled account allows it), per account, history.
import { withAuth } from "./_lib/auth.js";
import { getJson, putJson, del, pushList, readList, readBody, json, sameOrigin, dbConnected, maskPhone } from "./_lib/store.js";

export const CHANNELS = ["marketingContact", "email", "sms", "voiceCalls", "alexaNotifications"];
const clip = (v, n = 60) => String(v ?? "").slice(0, n);
export const cleanConsent = (c) => Object.fromEntries(CHANNELS.map((k) => [k, Boolean(c?.[k])]));

// The customer's combined consent across their enrolled accounts, or null if none.
export async function currentConsent(customerId) {
  const rec = await getJson(`consent:${customerId}`);
  const accounts = Object.values(rec?.byProgram || {});
  if (!accounts.length) return null;
  const consent = Object.fromEntries(CHANNELS.map((k) => [k, accounts.some((a) => a.consent[k])]));
  const latest = accounts.map((a) => a.recordedAt).sort().at(-1);
  return { consent, source: "enrollment", recordedAt: latest, programs: Object.keys(rec.byProgram) };
}

async function handler(req, res) {
  try {
    if (req.method === "GET") {
      const id = clip(new URL(req.url, "http://x").searchParams.get("customerId"));
      if (!id) return json(res, 400, { error: "customerId is required" });
      const rec = await getJson(`consent:${id}`);
      const mask = (r) => (r ? { ...r, phoneNumber: maskPhone(r.phoneNumber) } : r);
      const byProgram = Object.fromEntries(Object.entries(rec?.byProgram || {}).map(([k, v]) => [k, mask(v)]));
      return json(res, 200, { dbConnected, current: await currentConsent(id), byProgram, history: (await readList(`consent-log:${id}`, 20)).map(mask) });
    }
    if (!["POST", "DELETE"].includes(req.method)) return json(res, 405, { error: "GET, POST or DELETE" });
    if (!sameOrigin(req)) return json(res, 403, { error: "Forbidden" });
    const b = await readBody(req);
    const customerId = clip(b.customerId);
    const program = clip(b.program, 40);
    if (!customerId || !program) return json(res, 400, { error: "customerId and program are required" });
    const rec = (await getJson(`consent:${customerId}`)) || { customerId, byProgram: {} };

    if (req.method === "DELETE") {
      delete rec.byProgram[program];
      if (!Object.keys(rec.byProgram).length) {
        await del(`consent:${customerId}`, `consent-log:${customerId}`);
        return json(res, 200, { ok: true, stored: dbConnected, deleted: "all", current: null });
      }
      await putJson(`consent:${customerId}`, rec, { keep: true });
      await pushList(`consent-log:${customerId}`, { customerId, program, action: "unenrolled", recordedAt: new Date().toISOString() }, 50);
      return json(res, 200, { ok: true, stored: dbConnected, deleted: program, current: await currentConsent(customerId) });
    }

    const phone = clip(b.phoneNumber, 20).replace(/[\s-]/g, "");
    const record = {
      customerId,
      program,
      phoneNumber: /^\+[1-9]\d{6,14}$/.test(phone) ? phone : "",
      consent: cleanConsent(b.consent),
      termsAccepted: Boolean(b.termsAccepted),
      recordedAt: new Date().toISOString(),
    };
    rec.byProgram[program] = record;
    await putJson(`consent:${customerId}`, rec, { keep: true });
    await pushList(`consent-log:${customerId}`, { ...record, action: "enrolled" }, 50);
    return json(res, 200, { ok: true, stored: dbConnected, consent: record.consent });
  } catch (error) {
    return json(res, 500, { error: String(error.message).slice(0, 200) });
  }
}

// Only signed-in ReCart testers (see api/_lib/auth.js); the middleware checks too.
export default withAuth(handler);
