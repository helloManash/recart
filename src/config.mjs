// Runtime configuration. Every value has a safe default; override with environment variables.
// HOST defaults to loopback on purpose: the demo has no authentication, so it must not be reachable
// from other machines. Reach it from a laptop with an SSH port forward, e.g.
//   ssh -L 7420:127.0.0.1:7420 <dev-desktop>

const env = process.env;

function num(name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

export const config = Object.freeze({
  host: env.RECART_HOST || "127.0.0.1",
  port: num("RECART_PORT", 7420),

  // Drop-off detection (seconds). Short defaults so a live demo does not wait; production would use minutes.
  abandonAfterSeconds: num("RECART_ABANDON_SECONDS", 20),
  heartbeatTimeoutSeconds: num("RECART_HEARTBEAT_TIMEOUT_SECONDS", 15),

  // Guardrails.
  minSavingsYen: num("RECART_MIN_SAVINGS_YEN", 100),
  contactCapPerDays: num("RECART_CONTACT_CAP_DAYS", 7),
  quietHoursStart: num("RECART_QUIET_START_HOUR", 21), // local customer time, 24h clock
  quietHoursEnd: num("RECART_QUIET_END_HOUR", 9),
  ignoreQuietHours: env.RECART_IGNORE_QUIET_HOURS === "1", // demo convenience, off by default
  linkTtlHours: num("RECART_LINK_TTL_HOURS", 24),

  // Gen AI (ReCart Store Bedrock Converse API). Disabled automatically when no AWS credentials are found.
  awsRegion: env.RECART_AWS_REGION || env.AWS_REGION || "us-west-2",
  awsProfile: env.RECART_AWS_PROFILE || env.AWS_PROFILE || "",
  // Defaults are on the internal "Supported" model list (Claude Sonnet / Haiku 4.5). Override if your account has others enabled.
  bedrockModelId: env.RECART_BEDROCK_MODEL_ID || "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
  bedrockFastModelId: env.RECART_BEDROCK_FAST_MODEL_ID || "us.anthropic.claude-haiku-4-5-20251001-v1:0",
  // Optional endpoint override, e.g. the internal PoC endpoint <custom endpoint>
  bedrockEndpoint: env.RECART_BEDROCK_ENDPOINT || "",
  llmMode: env.RECART_LLM || "auto", // auto | bedrock | template
  llmTimeoutMs: num("RECART_LLM_TIMEOUT_MS", 12000),

  // Text to speech with ReCart Store Polly. When unavailable the phone page falls back to the browser's voices.
  pollyEnabled: env.RECART_POLLY !== "0",

  // Where a recovery link sends the customer.
  //   local  -> this demo store's SPC page, with the points pre-applied
  //   cart   -> <externalBase>/checkout/entry/cart (a fresh purchase; old purchases expire)
  //   purchase -> <externalBase>/checkout/p/<purchaseId>/spc (only while the purchase is still live)
  linkMode: env.RECART_LINK_MODE || "local",
  externalBase: env.RECART_EXTERNAL_BASE || "",

  // Requests from a browser must come from this server's own pages or from a Chrome extension.
  // Optionally pin the extension id.
  allowedExtensionId: env.RECART_EXTENSION_ID || "",
  // Exact extra origins allowed to call the API, such as one Midway-gated Tunnels URL. Comma-separated.
  allowedOrigins: String(env.RECART_ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean),

  // Real SMS (AWS End User Messaging) to one verified phone, used for one demo customer.
  realSmsTo: env.RECART_REAL_SMS_TO || "", // E.164, must be a verified destination in the sandbox
  realSmsCustomer: env.RECART_REAL_SMS_CUSTOMER || "demo-hanako",
  smsRegion: env.RECART_SMS_REGION || "ap-south-1",
  publicBase: (env.RECART_PUBLIC_BASE || "").replace(/\/$/, ""), // e.g. the Tunnels URL, used in real SMS links

  // Real phone call through ElevenLabs Conversational AI (organiser-approved). Keys come from the environment only.
  elevenApiKey: env.ELEVENLABS_API_KEY || "",
  elevenAgentId: env.ELEVENLABS_AGENT_ID || "",
  elevenPhoneNumberId: env.ELEVENLABS_PHONE_NUMBER_ID || "",
  elevenProvider: env.ELEVENLABS_PROVIDER || "sip_trunk", // sip_trunk (Chime Voice Connector) | twilio

  dataFile: env.RECART_DATA_FILE || "", // optional JSON snapshot path; empty keeps state in memory only
});
