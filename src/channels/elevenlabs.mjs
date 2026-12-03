// ElevenLabs Conversational AI: places a real outbound phone call and reads the result afterwards.
// Default route is a SIP trunk (our ReCart Store Chime SDK Voice Connector); set ELEVENLABS_PROVIDER=twilio for a
// Twilio number imported into ElevenLabs instead. Only outbound HTTPS from this server; nothing has to reach us.
// Only synthetic order facts are sent: first name, items, totals and points. Never internal details.
const BASE = "https://api.elevenlabs.io/v1/convai";

async function call(path, { method = "GET", body, apiKey }) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { "xi-api-key": apiKey, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!response.ok) throw new Error(`ElevenLabs ${response.status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}

export function elevenLabsReady(config) {
  return Boolean(config.elevenApiKey && config.elevenAgentId && config.elevenPhoneNumberId);
}

export async function startCall(config, { to, variables }) {
  const path = config.elevenProvider === "twilio" ? "/twilio/outbound-call" : "/sip-trunk/outbound-call";
  const result = await call(path, {
    method: "POST",
    apiKey: config.elevenApiKey,
    body: {
      agent_id: config.elevenAgentId,
      agent_phone_number_id: config.elevenPhoneNumberId,
      to_number: to,
      conversation_initiation_client_data: { dynamic_variables: variables },
    },
  });
  // The SIP trunk endpoint answers 200 even when the dial fails (for example a SIP 403), so check the flag.
  if (result.success === false) throw new Error(`ElevenLabs call not placed: ${String(result.message || "unknown").slice(0, 200)}`);
  return result;
}

export async function getConversation(config, conversationId) {
  return call(`/conversations/${encodeURIComponent(conversationId)}`, { apiKey: config.elevenApiKey });
}

// Pulls the agent's "data collection" answers out of a finished conversation.
export function callOutcome(conversation) {
  const results = conversation?.analysis?.data_collection_results || {};
  const value = (key) => results[key]?.value;
  const wants = value("wants_link");
  return {
    done: ["done", "failed"].includes(conversation?.status),
    wantsLink: wants === true || String(wants).toLowerCase() === "true" || String(wants).toLowerCase() === "yes",
    reason: value("reason") ? String(value("reason")).slice(0, 300) : null,
    optOut: value("opt_out") === true || String(value("opt_out")).toLowerCase() === "true",
    summary: conversation?.analysis?.transcript_summary ? String(conversation.analysis.transcript_summary).slice(0, 500) : null,
    transcript: (conversation?.transcript || []).map((t) => ({ who: t.role === "agent" ? "agent" : "customer", text: t.message })).filter((t) => t.text),
  };
}
