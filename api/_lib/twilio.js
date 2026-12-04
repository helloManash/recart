// Sends one WhatsApp or text message through Twilio's REST API. No dependencies. Settings come from env vars, never code:
//   TWILIO_ACCOUNT_SID     the account (AC...)
//   TWILIO_API_KEY_SID     an API key (SK...) and its secret: revocable, unlike the account auth token
//   TWILIO_API_KEY_SECRET
//   TWILIO_WHATSAPP_FROM   the WhatsApp sender, e.g. the sandbox number +14155238886
//   TWILIO_SMS_FROM        a Twilio phone number for text messages (optional)
//   NOTIFY_SMS_FALLBACK=1  if a WhatsApp send fails, try a text message instead (optional)
const BASE = "https://api.twilio.com/2010-04-01";
const number = (n) => String(n || "").replace(/^whatsapp:/, "").trim();

async function sendOne(channel, to, body, fetchFn) {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_API_KEY_SID: key, TWILIO_API_KEY_SECRET: secret } = process.env;
  const from = number(channel === "whatsapp" ? process.env.TWILIO_WHATSAPP_FROM : process.env.TWILIO_SMS_FROM);
  if (!sid || !key || !secret || !from) throw new Error(`Twilio settings are missing for ${channel}`);
  const prefix = channel === "whatsapp" ? "whatsapp:" : "";
  const r = await fetchFn(`${BASE}/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: prefix + to, From: prefix + from, Body: body }).toString(),
    signal: AbortSignal.timeout(10000),
  });
  const d = await r.json().catch(() => ({}));
  // Twilio's code tells the caller what to fix, e.g. 63015 = the phone hasn't joined the WhatsApp sandbox.
  if (!r.ok) throw new Error(`Twilio ${r.status}, code ${d.code ?? "?"}: ${String(d.message || "no detail").slice(0, 150)}`);
  return { channel, messageSid: d.sid, providerStatus: d.status };
}

// channel: "whatsapp" or "sms". Returns { channel, messageSid, providerStatus[, fellBackFrom] } or throws.
export async function sendTwilio({ channel, to, body }, { fetchFn = fetch } = {}) {
  try {
    return await sendOne(channel, to, body, fetchFn);
  } catch (e) {
    if (channel !== "whatsapp" || process.env.NOTIFY_SMS_FALLBACK !== "1" || !process.env.TWILIO_SMS_FROM) throw e;
    console.warn(`notify: WhatsApp failed (${e.message}); trying a text message`);
    return { ...(await sendOne("sms", to, body, fetchFn)), fellBackFrom: "whatsapp" };
  }
}
