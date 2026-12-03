// AWS End User Messaging (SMS and voice, API "PinpointSMSVoiceV2"), signed by hand like the rest of the app.
// Only ever sends to destination numbers that the account owner has verified in the sandbox.
import { signRequest, loadCredentials } from "../llm/aws.mjs";

export async function eum(action, body = {}, { region = "ap-south-1", profile = "", timeoutMs = 15000 } = {}) {
  const credentials = await loadCredentials(profile);
  if (!credentials) throw new Error("No AWS credentials");
  const host = `sms-voice.${region}.amazonaws.com`;
  const payload = JSON.stringify(body);
  const headers = signRequest({
    method: "POST",
    host,
    path: "/",
    headers: { "content-type": "application/x-amz-json-1.0", "x-amz-target": `PinpointSMSVoiceV2.${action}` },
    body: payload,
    region,
    service: "sms-voice",
    credentials,
  });
  const response = await fetch(`https://${host}/`, { method: "POST", headers, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(`${action} ${response.status}: ${(data.message || data.Message || text).slice(0, 300)}`);
  return data;
}
