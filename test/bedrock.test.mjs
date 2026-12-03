// Exercises the Bedrock code path against a local fake Converse endpoint (no AWS calls).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Bedrock } from "../src/llm/bedrock.mjs";
import { clearCredentialCache } from "../src/llm/aws.mjs";
import { ReCartAgent } from "../src/agent.mjs";
import { findCustomer } from "../src/fixtures.mjs";
import { bestPointsOffer } from "../src/points.mjs";

let fake;
let endpoint;
const seen = [];
let reply = "";

before(async () => {
  process.env.AWS_ACCESS_KEY_ID = "AKIDEXAMPLE";
  process.env.AWS_SECRET_ACCESS_KEY = "test-secret";
  delete process.env.AWS_SESSION_TOKEN;
  clearCredentialCache();
  fake = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ output: { message: { role: "assistant", content: [{ text: reply }] } }, usage: { inputTokens: 10, outputTokens: 5 } }));
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${fake.address().port}`;
});
after(() => {
  fake.close();
  delete process.env.AWS_ACCESS_KEY_ID;
  delete process.env.AWS_SECRET_ACCESS_KEY;
  clearCredentialCache();
});

const config = {
  llmMode: "bedrock",
  awsRegion: "us-west-2",
  awsProfile: "",
  bedrockEndpoint: "",
  bedrockModelId: "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
  bedrockFastModelId: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
  llmTimeoutMs: 3000,
};

test("agent uses Bedrock output and signs the request", async () => {
  const bedrock = new Bedrock({ ...config, bedrockEndpoint: endpoint });
  const agent = new ReCartAgent({ bedrock, config: { ...config, bedrockEndpoint: endpoint } });
  const customer = findCustomer("demo-hanako");
  const purchase = { pricing: { totalYen: 1840 }, items: [] };
  const offer = bestPointsOffer(customer, 1840);

  reply = '```json\n{"text":"Hanako様、AIアシスタントです。","subtitle":"Hi Hanako, AI assistant here.","rationale":"short"}\n```';
  const opening = await agent.planContact({ customer, purchase, offer, channel: "voice" });
  assert.equal(opening.text, "Hanako様、AIアシスタントです。");
  assert.match(opening.source, /^bedrock:/);
  const call = seen.at(-1);
  assert.equal(call.url, "/model/us.anthropic.claude-sonnet-4-5-20250929-v1%3A0/converse");
  assert.match(call.auth, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-west-2\/bedrock\/aws4_request/);
  assert.equal(call.body.messages[0].role, "user");
  assert.match(call.body.system[0].text, /never pushy/);

  reply = '{"intent":"accept","reply":"お送りしました。","reply_en":"Sent.","endCall":true}';
  const turn = await agent.respond({ customer, purchase, offer, contact: { transcript: [] }, utterance: "お願いします" });
  assert.equal(turn.intent, "accept");
  assert.equal(turn.kind, "send_link");
  assert.equal(seen.at(-1).url, "/model/us.anthropic.claude-haiku-4-5-20251001-v1%3A0/converse");

  reply = "not json at all";
  const fallback = await agent.respond({ customer, purchase, offer, contact: { transcript: [] }, utterance: "はい" });
  assert.equal(fallback.intent, "accept");
  assert.match(fallback.source, /template/);
});

test("falls back to templates when Bedrock errors", async () => {
  const bad = createServer((req, res) => {
    res.writeHead(403, { "content-type": "application/json" });
    res.end('{"message":"You don\'t have access to the model"}');
  });
  await new Promise((r) => bad.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${bad.address().port}`;
  const bedrock = new Bedrock({ ...config, bedrockEndpoint: url });
  const agent = new ReCartAgent({ bedrock, config });
  const customer = findCustomer("demo-priya");
  const offer = bestPointsOffer(customer, 5000);
  const opening = await agent.planContact({ customer, purchase: { pricing: { totalYen: 5000 }, items: [] }, offer, channel: "voice" });
  assert.match(opening.source, /template \(bedrock error\)/);
  assert.match(bedrock.status.lastError, /Bedrock 403/);
  bad.close();
});
