// Batch simulator: runs many synthetic drop-offs through the real pipeline (eligibility, agent
// templates, links, orders) with customer behaviour drawn from stated assumptions. It shows what the
// funnel would look like at scale. The numbers are an illustration, not a forecast; the assumptions
// are returned with the result and shown on the dashboard.

import { CATALOG, PROGRAMS, registerSimulatedCustomer } from "./fixtures.mjs";
import { priceCart } from "./points.mjs";
import { Orchestrator } from "./orchestrator.mjs";
import { ReCartAgent } from "./agent.mjs";

export const DEFAULT_ASSUMPTIONS = Object.freeze({
  marketingConsentRate: 0.7,
  alexaDeviceRate: 0.3,
  voiceOptInRate: 0.25,
  smsConsentRate: 0.6,
  callAnswerRate: 0.55,
  callYesRate: 0.45,
  callQuestionRate: 0.15,
  alexaFinishRate: 0.4,
  clickAfterYesRate: 0.7,
  clickColdMessageRate: 0.2,
  orderAfterClickRate: 0.75,
});

const REASON_PHRASES = [
  ["saving_points", 30, "ポイントは貯めておきたいので", "I'm saving my points for something else"],
  ["unaware_of_points", 20, "ポイントが使えるとは知らなかったです", "I didn't know I could use them"],
  ["changed_mind", 15, "ちょっと高いと思って", "It felt a bit expensive"],
  ["just_browsing", 12, "比較していただけです", "I was just comparing"],
  ["points_too_few", 10, "ポイントが少ないので", "Not enough points to bother"],
  ["delivery", 8, "配送日が遅かったので", "The delivery date was too late"],
  ["payment_problem", 5, "カードでエラーが出ました", "My card showed an error"],
];

// Small seeded PRNG (mulberry32) so a batch is reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickWeighted(random, rows) {
  const total = rows.reduce((sum, row) => sum + row[1], 0);
  let roll = random() * total;
  for (const row of rows) {
    roll -= row[1];
    if (roll <= 0) return row;
  }
  return rows[rows.length - 1];
}

export async function simulateBatch({ state, config, detector, count = 200, seed = 42, assumptions = {} }) {
  const a = { ...DEFAULT_ASSUMPTIONS, ...assumptions };
  const random = rng(seed);
  const agent = new ReCartAgent({ bedrock: null, config }); // templates only: fast and free
  const orchestrator = new Orchestrator({ state, config: { ...config, ignoreQuietHours: true }, agent, detector });
  const programs = Object.keys(PROGRAMS);
  const startCount = state.contacts.size;

  state.muted += 1;
  try {
    for (let i = 0; i < count; i += 1) {
      const id = `sim-${seed}-${String(i).padStart(4, "0")}`;
      const language = random() < 0.85 ? "ja" : "en";
      const hasAlexaDevice = random() < a.alexaDeviceRate;
      const consent = {
        marketingContact: random() < a.marketingConsentRate,
        voiceCalls: random() < a.voiceOptInRate,
        alexaNotifications: hasAlexaDevice,
        sms: random() < a.smsConsentRate,
      };
      const program = programs[Math.floor(random() * programs.length)];
      const balance = Math.round(Math.exp(4.5 + random() * 4.5)); // about 90 to 8,100 points
      const preferred = ["voice", "alexa", "sms"][Math.floor(random() * 3)];
      const customer = registerSimulatedCustomer({
        id,
        name: language === "ja" ? "お客様" : "Customer",
        language,
        timezone: "Asia/Tokyo",
        hasAlexaDevice,
        preferredChannel: preferred,
        consent,
        points: [{ program, balance, applyByDefault: false }],
      });

      const lines = 1 + Math.floor(random() * 3);
      const items = [];
      for (let j = 0; j < lines; j += 1) {
        const product = CATALOG[Math.floor(random() * CATALOG.length)];
        if (!items.find((it) => it.asin === product.asin)) items.push({ asin: product.asin, quantity: 1 + Math.floor(random() * 2) });
      }
      const pricing = priceCart(items);
      const purchase = detector.view({ customerId: customer.id, source: "sim", pricing, items: pricing.lines });
      purchase.simulated = true;
      purchase.status = "abandoned";
      purchase.abandonedAt = state.now();

      const contact = await orchestrator.onAbandoned(purchase);
      if (!contact) continue;
      contact.simulated = true;
      if (contact.status === "skipped") continue;

      let warm = false;
      if (contact.channel === "voice") {
        if (random() < a.callAnswerRate) {
          orchestrator.answerCall(contact.id);
          const roll = random();
          if (roll < a.callYesRate) {
            await orchestrator.customerSays(contact.id, language === "ja" ? "はい、お願いします" : "Yes please");
            warm = true;
          } else if (roll < a.callYesRate + a.callQuestionRate) {
            await orchestrator.customerSays(contact.id, language === "ja" ? "いくらになりますか？" : "How much would I pay?");
            if (random() < 0.7) {
              await orchestrator.customerSays(contact.id, language === "ja" ? "はい、送ってください" : "Okay, send it");
              warm = true;
            }
          }
          if (!warm && contact.status === "in_progress") {
            await orchestrator.customerSays(contact.id, language === "ja" ? "いいえ、今は結構です" : "No, not now");
            const reason = pickWeighted(random, REASON_PHRASES);
            if (contact.status === "in_progress") await orchestrator.customerSays(contact.id, language === "ja" ? reason[2] : reason[3]);
          }
        } else {
          orchestrator.missedCall(contact.id);
        }
      } else if (contact.channel === "alexa") {
        if (random() < a.alexaFinishRate) {
          orchestrator.alexaAction(contact.id, "finish");
          warm = true;
        } else {
          orchestrator.alexaAction(contact.id, "dismiss");
        }
      }

      if (contact.linkToken && random() < (warm ? a.clickAfterYesRate : a.clickColdMessageRate)) {
        const { url } = orchestrator.openLink(contact.linkToken);
        const freshId = new URL(url, "http://local").searchParams.get("purchase");
        const fresh = freshId && state.purchases.get(freshId);
        if (fresh) {
          fresh.simulated = true;
          if (random() < a.orderAfterClickRate) orchestrator.placeOrder({ purchaseId: fresh.id, pointsProgram: contact.offer?.program });
        }
      }
    }
  } finally {
    state.muted -= 1;
  }
  const created = state.contacts.size - startCount;
  state.emit("sim.completed", { count, seed, contacts: created });
  return { count, seed, assumptions: a, contacts: created };
}
