// ReCart Store Bedrock Converse API client, plus a small JSON helper.
// Only synthetic demo data is ever sent: cart lines, totals, points, and the simulated customer's words.

import { awsPost, loadCredentials } from "./aws.mjs";

export class Bedrock {
  constructor(config) {
    this.config = config;
    this.status = { mode: "unknown", lastError: null, calls: 0, failures: 0 };
  }

  endpoint() {
    return this.config.bedrockEndpoint || `https://bedrock-runtime.${this.config.awsRegion}.amazonaws.com`;
  }

  // Resolves whether Bedrock should be tried at all.
  async available() {
    if (this.config.llmMode === "template") {
      this.status.mode = "template";
      return false;
    }
    try {
      const credentials = await loadCredentials(this.config.awsProfile);
      this.status.mode = credentials ? "bedrock" : "template (no AWS credentials found)";
      return Boolean(credentials);
    } catch (error) {
      this.status.mode = "template (credentials error)";
      this.status.lastError = String(error.message || error);
      return false;
    }
  }

  async converse({ system, prompt, modelId = this.config.bedrockModelId, maxTokens = 600, temperature = 0.4 }) {
    const credentials = await loadCredentials(this.config.awsProfile);
    if (!credentials) throw new Error("No AWS credentials");
    this.status.calls += 1;
    const url = `${this.endpoint()}/model/${encodeURIComponent(modelId)}/converse`;
    const response = await awsPost({
      url,
      region: this.config.awsRegion,
      service: "bedrock",
      credentials,
      timeoutMs: this.config.llmTimeoutMs,
      body: {
        system: [{ text: system }],
        messages: [{ role: "user", content: [{ text: prompt }] }],
        inferenceConfig: { maxTokens, temperature },
      },
    });
    const text = await response.text();
    if (!response.ok) {
      this.status.failures += 1;
      // Keep the AWS error message (it never contains credentials) but trim it.
      this.status.lastError = `Bedrock ${response.status}: ${text.slice(0, 300)}`;
      throw new Error(this.status.lastError);
    }
    const data = JSON.parse(text);
    const out = data?.output?.message?.content?.map((part) => part.text || "").join("") || "";
    this.status.lastError = null;
    return { text: out, usage: data.usage || null, modelId };
  }

  // Ask for a JSON object; tolerate code fences or prose around it.
  async converseJson(args) {
    const { text, modelId } = await this.converse(args);
    const json = extractJson(text);
    if (!json) throw new Error(`Model did not return JSON: ${text.slice(0, 200)}`);
    return { json, modelId };
  }
}

export function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}
