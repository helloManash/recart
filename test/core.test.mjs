import { test } from "node:test";
import assert from "node:assert/strict";

import { priceCart, bestPointsOffer, usableYen } from "../src/points.mjs";
import { decideContact, inQuietHours, localHour, SKIP_REASONS } from "../src/eligibility.mjs";
import { DropOffDetector } from "../src/detector.mjs";
import { State } from "../src/state.mjs";
import { ReCartAgent } from "../src/agent.mjs";
import { Orchestrator } from "../src/orchestrator.mjs";
import { findCustomer } from "../src/fixtures.mjs";
import { signingKey, rfc3986, signRequest } from "../src/llm/aws.mjs";
import { extractJson } from "../src/llm/bedrock.mjs";
import { simulateBatch } from "../src/simulator.mjs";
import { computeMetrics } from "../src/metrics.mjs";

const baseConfig = {
  abandonAfterSeconds: 20,
  heartbeatTimeoutSeconds: 15,
  minSavingsYen: 100,
  contactCapPerDays: 7,
  quietHoursStart: 21,
  quietHoursEnd: 9,
  ignoreQuietHours: false,
  linkTtlHours: 24,
  linkMode: "local",
  externalBase: "",
  llmMode: "template",
  bedrockFastModelId: "x",
};

// 2026-12-03 03:00 UTC = 12:00 in Tokyo (outside quiet hours)
const NOON_TOKYO = Date.parse("2026-12-03T03:00:00Z");

function clock(start = NOON_TOKYO) {
  let t = start;
  return { now: () => t, advance: (s) => (t += s * 1000) };
}

test("priceCart adds shipping below the free threshold", () => {
  const p = priceCart([{ asin: "B0DEMO0001", quantity: 1 }]);
  assert.equal(p.subtotalYen, 1380);
  assert.equal(p.shippingYen, 460);
  assert.equal(p.totalYen, 1840);
  const free = priceCart([{ asin: "B0DEMO0002", quantity: 1 }]);
  assert.equal(free.shippingYen, 0);
});

test("points can never pay more than the order total", () => {
  assert.equal(usableYen({ program: "VPoints", balance: 5000 }, 1840), 1840);
  assert.equal(usableYen({ program: "VPoints", balance: 1200 }, 1840), 1200);
  const offer = bestPointsOffer(findCustomer("demo-taro"), 2000);
  assert.equal(offer.program, "RecruitPoints");
  assert.equal(offer.coversWholeOrder, true);
  assert.equal(offer.remainingYen, 0);
  assert.equal(offer.alternatives[0].program, "DocomoPoints");
});

test("quiet hours wrap around midnight", () => {
  assert.equal(inQuietHours(22, 21, 9), true);
  assert.equal(inQuietHours(3, 21, 9), true);
  assert.equal(inQuietHours(12, 21, 9), false);
  assert.equal(localHour("Asia/Tokyo", NOON_TOKYO), 12);
});

test("eligibility: consent, points, cap, quiet hours and channel rules", () => {
  const purchase = { status: "abandoned", pricing: { totalYen: 1840 } };
  const hanako = findCustomer("demo-hanako");
  const ok = decideContact({ customer: hanako, purchase, config: baseConfig, now: NOON_TOKYO });
  assert.equal(ok.contact, true);
  assert.equal(ok.channel, "voice");
  assert.equal(ok.linkChannel, "sms");

  const kenji = findCustomer("demo-kenji");
  assert.equal(decideContact({ customer: kenji, purchase, config: baseConfig, now: NOON_TOKYO }).reason, SKIP_REASONS.noConsent);

  const tiny = { ...hanako, points: [{ program: "VPoints", balance: 50 }] };
  assert.equal(decideContact({ customer: tiny, purchase, config: baseConfig, now: NOON_TOKYO }).reason, SKIP_REASONS.tooSmall);

  const recent = [{ id: "c1", status: "link_sent", createdAt: NOON_TOKYO - 3600 * 1000 }];
  assert.equal(decideContact({ customer: hanako, purchase, contactsForCustomer: recent, config: baseConfig, now: NOON_TOKYO }).reason, SKIP_REASONS.frequencyCap);

  const night = Date.parse("2026-12-03T14:00:00Z"); // 23:00 Tokyo
  assert.equal(decideContact({ customer: hanako, purchase, config: baseConfig, now: night }).reason, SKIP_REASONS.quietHours);

  const taro = findCustomer("demo-taro"); // no voice opt-in, prefers Alexa
  assert.equal(decideContact({ customer: taro, purchase, config: baseConfig, now: NOON_TOKYO }).channel, "alexa");
  const noVoice = { ...hanako, consent: { ...hanako.consent, voiceCalls: false }, hasAlexaDevice: false };
  assert.equal(decideContact({ customer: noVoice, purchase, config: baseConfig, now: NOON_TOKYO }).channel, "sms");
});

test("detector: exit, wait, abandon; placed cancels; heartbeat timeout counts as exit", () => {
  const c = clock();
  const state = new State({ now: c.now });
  const abandoned = [];
  const d = new DropOffDetector({ state, config: baseConfig, onAbandoned: (p) => abandoned.push(p.id) });

  const a = d.view({ customerId: "demo-hanako", pricing: { totalYen: 1840 } });
  d.exit(a.id);
  c.advance(19);
  d.sweep();
  assert.equal(a.status, "exited");
  c.advance(1);
  d.sweep();
  assert.equal(a.status, "abandoned");
  assert.deepEqual(abandoned, [a.id]);

  const b = d.view({ customerId: "demo-hanako", pricing: { totalYen: 1840 } });
  d.exit(b.id);
  d.placed(b.id);
  c.advance(60);
  d.sweep();
  assert.equal(b.status, "placed");

  const e = d.view({ customerId: "demo-hanako", pricing: { totalYen: 1840 } });
  c.advance(16);
  d.sweep();
  assert.equal(e.status, "exited");
  d.heartbeat(e.id); // came back
  assert.equal(e.status, "active");
});

test("agent templates: accept, question, decline then reason, opt-out", () => {
  const agent = new ReCartAgent({ bedrock: null, config: baseConfig });
  const customer = findCustomer("demo-hanako");
  const purchase = { pricing: { totalYen: 1840 }, items: [] };
  const offer = bestPointsOffer(customer, 1840);
  const contact = { transcript: [] };
  return (async () => {
    const opening = await agent.planContact({ customer, purchase, offer, channel: "voice" });
    assert.match(opening.text, /Vポイント/);
    assert.match(opening.text, /¥1,200/);
    assert.match(opening.subtitle, /AI assistant/);
    assert.equal((await agent.respond({ customer, purchase, offer, contact, utterance: "はい、お願いします" })).intent, "accept");
    assert.equal((await agent.respond({ customer, purchase, offer, contact, utterance: "いくらになりますか？" })).intent, "question");
    const decline = await agent.respond({ customer, purchase, offer, contact, utterance: "いいえ、今は結構です" });
    assert.equal(decline.intent, "decline");
    contact.transcript.push({ role: "agent", kind: "ask_reason", text: decline.reply });
    const reason = await agent.respond({ customer, purchase, offer, contact, utterance: "ポイントは貯めておきたいので" });
    assert.equal(reason.intent, "reason_given");
    assert.equal(reason.reasonCategory, "saving_points");
    assert.equal((await agent.respond({ customer, purchase, offer, contact: { transcript: [] }, utterance: "もう電話しないでください" })).intent, "opt_out");
  })();
});

test("orchestrator end to end: call, yes, link, recovered order", async () => {
  const c = clock();
  const state = new State({ now: c.now });
  const agent = new ReCartAgent({ bedrock: null, config: baseConfig });
  let orch;
  const detector = new DropOffDetector({ state, config: baseConfig, onAbandoned: (p) => orch.onAbandoned(p) });
  orch = new Orchestrator({ state, config: baseConfig, agent, detector });

  const pricing = priceCart([{ asin: "B0DEMO0001", quantity: 1 }]);
  const purchase = detector.view({ customerId: "demo-hanako", pricing, items: pricing.lines });
  detector.exit(purchase.id);
  c.advance(21);
  detector.sweep();
  await new Promise((r) => setImmediate(r));
  const contact = [...state.contacts.values()][0];
  assert.equal(contact.status, "ringing");
  orch.answerCall(contact.id);
  await orch.customerSays(contact.id, "はい");
  assert.equal(contact.status, "link_sent");
  assert.ok(contact.acceptedAt);
  const { url } = orch.openLink(contact.linkToken);
  const freshId = new URL(url, "http://x").searchParams.get("purchase");
  const order = orch.placeOrder({ purchaseId: freshId, pointsProgram: "VPoints" });
  assert.equal(order.pointsYen, 1200);
  assert.equal(order.chargedYen, 640);
  assert.equal(contact.status, "recovered");
  const m = computeMetrics(state).live;
  assert.equal(m.recovered, 1);
  assert.equal(m.gmsRecoveredYen, 1840);

  // Opt-out is remembered: a second drop-off is skipped.
  const p2 = detector.view({ customerId: "demo-priya", pricing, items: pricing.lines });
  detector.exit(p2.id);
  c.advance(21);
  detector.sweep();
  await new Promise((r) => setImmediate(r));
  const priya = [...state.contacts.values()].find((x) => x.customerId === "demo-priya");
  orch.answerCall(priya.id);
  await orch.customerSays(priya.id, "Please don't call me again");
  assert.equal(priya.status, "opted_out");
  c.advance(8 * 24 * 3600); // past the frequency cap
  const p3 = detector.view({ customerId: "demo-priya", pricing, items: pricing.lines });
  detector.exit(p3.id);
  c.advance(21);
  detector.sweep();
  await new Promise((r) => setImmediate(r));
  const last = [...state.contacts.values()].filter((x) => x.customerId === "demo-priya").pop();
  assert.equal(last.skipReason, SKIP_REASONS.noConsent);
});

test("links expire and reject unknown tokens", async () => {
  const c = clock();
  const state = new State({ now: c.now });
  const agent = new ReCartAgent({ bedrock: null, config: baseConfig });
  let orch;
  const detector = new DropOffDetector({ state, config: baseConfig, onAbandoned: (p) => orch.onAbandoned(p) });
  orch = new Orchestrator({ state, config: baseConfig, agent, detector });
  assert.throws(() => orch.openLink("nope"), /not valid/);
  const pricing = priceCart([{ asin: "B0DEMO0001", quantity: 1 }]);
  const purchase = detector.view({ customerId: "demo-hanako", pricing, items: pricing.lines });
  purchase.status = "abandoned";
  const contact = await orch.onAbandoned(purchase);
  orch.missedCall(contact.id); // falls back to SMS
  assert.equal(contact.status, "link_sent");
  c.advance(25 * 3600);
  assert.throws(() => orch.openLink(contact.linkToken), /expired/);
});

test("simulated batch runs through the pipeline", async () => {
  const state = new State({ now: () => NOON_TOKYO });
  const detector = new DropOffDetector({ state, config: baseConfig });
  const result = await simulateBatch({ state, config: baseConfig, detector, count: 120, seed: 3 });
  assert.equal(result.count, 120);
  const m = computeMetrics(state).simulated;
  assert.equal(m.dropOffs, 120);
  assert.ok(m.contacted > 0 && m.contacted < 120);
  assert.ok(m.recovered > 0);
  assert.equal(computeMetrics(state).live.dropOffs, 0);
});

test("SigV4 signing key matches the AWS documentation example", () => {
  const key = signingKey("wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20150830", "us-east-1", "iam");
  assert.equal(key.toString("hex"), "c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9");
  assert.equal(rfc3986("a:b!'()*"), "a%3Ab%21%27%28%29%2A");
  const headers = signRequest({
    method: "POST",
    host: "bedrock-runtime.us-west-2.amazonaws.com",
    path: "/model/us.anthropic.claude-sonnet-4-5-20250929-v1%3A0/converse",
    body: "{}",
    region: "us-west-2",
    service: "bedrock",
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", sessionToken: "tok" },
    now: new Date("2026-12-03T00:00:00Z"),
  });
  assert.match(headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261203\/us-west-2\/bedrock\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
  assert.equal(headers["x-amz-security-token"], "tok");
});

test("extractJson tolerates fences and prose", () => {
  assert.deepEqual(extractJson('Sure:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('noise {"b":2} tail'), { b: 2 });
  assert.equal(extractJson("no json"), null);
});
