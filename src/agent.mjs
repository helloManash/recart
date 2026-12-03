// The ReCart agent: writes the outreach, runs the short conversation, and sorts the reason a customer
// gave for not finishing. Bedrock (Claude) does the language work; hard rules (consent, quiet hours,
// caps, maths) stay in code. Every model call has a template fallback so the demo never stalls.

import { formatYen } from "./points.mjs";
import { PROGRAMS } from "./fixtures.mjs";

export const REASON_CATEGORIES = Object.freeze({
  unaware_of_points: "Didn't know the points could be used",
  saving_points: "Saving points for something else",
  points_too_few: "Too few points to bother",
  changed_mind: "Changed mind about the item or price",
  delivery: "Delivery date or address",
  payment_problem: "Payment or checkout problem",
  just_browsing: "Was just browsing or comparing",
  other: "Other",
});

const MAX_TURNS = 6;

function facts({ customer, purchase, offer }) {
  const lang = customer.language === "ja" ? "ja" : "en";
  return {
    customerFirstName: customer.name,
    language: lang,
    orderTotalYen: purchase.pricing?.totalYen ?? null,
    items: (purchase.items || []).map((line) => ({ title: line.title?.[lang] || line.title?.en || line.title, quantity: line.quantity })),
    pointsProgram: offer.programName[lang],
    pointsProgramEnglish: offer.programName.en,
    pointsBalance: offer.balance,
    pointsCanPayYen: offer.usableYen,
    customerWouldPayYen: offer.remainingYen,
    coversWholeOrder: offer.coversWholeOrder,
  };
}

// ---------- templates (also the reference wording for the model) ----------

function templateOpening(f, channel) {
  const total = formatYen(f.orderTotalYen);
  const can = formatYen(f.pointsCanPayYen);
  const left = formatYen(f.customerWouldPayYen);
  if (f.language === "ja") {
    const pay = f.coversWholeOrder ? "お支払いは¥0になります。" : `お支払いは${left}だけになります。`;
    const text =
      channel === "alexa"
        ? `${f.customerFirstName}様、カートに商品が残っています。${f.pointsProgram}で${total}のうち${can}をお支払いいただけます。${pay}「アレクサ、注文を完了して」と話しかけてください。`
        : `${f.customerFirstName}様、こんにちは。ReCart StoreのAIアシスタントです。先ほどのご注文がまだ完了していないようです。お持ちの${f.pointsProgram}で、ご注文金額${total}のうち${can}をお支払いいただけます。${pay}ポイントを適用したリンクをお送りしましょうか？`;
    const subtitle =
      channel === "alexa"
        ? `${f.customerFirstName}, you have items waiting. Your ${f.pointsProgramEnglish} can pay ${can} of ${total}. Say "Alexa, finish my order".`
        : `Hi ${f.customerFirstName}, this is ReCart Store's AI assistant. Your order isn't finished yet. Your ${f.pointsProgramEnglish} can pay ${can} of your ${total} order, so you'd pay ${f.coversWholeOrder ? "¥0" : left}. Shall I send you a link with the points applied?`;
    return { text, subtitle };
  }
  const pay = f.coversWholeOrder ? "you'd pay nothing" : `you'd pay just ${left}`;
  const text =
    channel === "alexa"
      ? `${f.customerFirstName}, you have items waiting in your cart. Your ${f.pointsProgram} can pay ${can} of the ${total} total, so ${pay}. Say "Alexa, finish my order".`
      : `Hi ${f.customerFirstName}, this is ReCart Store's AI assistant calling about the order you started. Your ${f.pointsProgram} can pay ${can} of your ${total} order, so ${pay}. Shall I send you a link with the points already applied?`;
  return { text, subtitle: text };
}

function templateMessage(f, link) {
  if (f.language === "ja") {
    return `【ReCart Store】${f.pointsProgram}で${formatYen(f.pointsCanPayYen)}お支払いいただけます。ポイント適用済みでご注文を完了: ${link}`;
  }
  return `ReCart Store: your ${f.pointsProgram} can pay ${formatYen(f.pointsCanPayYen)} of your order. Finish checkout with points applied: ${link}`;
}

const YES = /\b(yes|yeah|yep|sure|ok(ay)?|please|send( it)?|go ahead)\b|はい|お願い|送って|いいよ|うん|ええ/i;
const NO = /\b(no|nope|not now|later|don'?t|stop|nah)\b|いいえ|結構|いらない|大丈夫です|やめ|今はいい/i;
const STOP = /\b(stop calling|don'?t call|unsubscribe|remove me)\b|電話しないで|連絡しないで/i;
const QUESTION = /\?|？|\b(how|what|why|which|when)\b|どう|何|なぜ|いつ|いくら/i;

function guessReason(text) {
  const t = text.toLowerCase();
  if (/save|saving|keep|貯め|取っておき/.test(t)) return "saving_points";
  if (/didn'?t know|not aware|知らな/.test(t)) return "unaware_of_points";
  if (/too (few|small|little)|not enough|少な/.test(t)) return "points_too_few";
  if (/price|expensive|cheaper|changed my mind|高い|やめ/.test(t)) return "changed_mind";
  if (/deliver|shipping|address|配送|届/.test(t)) return "delivery";
  if (/error|card|payment|failed|エラー|カード/.test(t)) return "payment_problem";
  if (/browsing|compar|just looking|見てた|比較/.test(t)) return "just_browsing";
  return "other";
}

function templateTurn(f, contact, utterance) {
  const ja = f.language === "ja";
  const askedWhy = contact.transcript.some((turn) => turn.role === "agent" && turn.kind === "ask_reason");
  if (STOP.test(utterance)) {
    return {
      intent: "opt_out",
      endCall: true,
      kind: "opt_out",
      reply: ja ? "承知しました。今後このようなご連絡はいたしません。失礼いたします。" : "Understood. We won't contact you like this again. Goodbye.",
      reply_en: "Understood. We won't contact you like this again. Goodbye.",
    };
  }
  if (askedWhy) {
    const category = guessReason(utterance);
    return {
      intent: "reason_given",
      endCall: true,
      kind: "thanks",
      reasonCategory: category,
      reasonSummary: utterance.slice(0, 160),
      reply: ja ? "教えていただきありがとうございます。ポイントはいつでもチェックアウトでご利用いただけます。失礼いたします。" : "Thanks for telling me. Your points will be there whenever you check out. Goodbye.",
      reply_en: "Thanks for telling me. Your points will be there whenever you check out. Goodbye.",
    };
  }
  if (YES.test(utterance) && !NO.test(utterance)) {
    return {
      intent: "accept",
      endCall: true,
      kind: "send_link",
      reply: ja
        ? `ありがとうございます。リンクを今お送りしました。タップすると${f.pointsProgram}が適用された状態でご注文画面が開きます。`
        : `Great. I've just sent the link. Tap it and checkout opens with your ${f.pointsProgram} already applied.`,
      reply_en: `Great. I've just sent the link. Tap it and checkout opens with your ${f.pointsProgramEnglish} already applied.`,
    };
  }
  if (NO.test(utterance)) {
    return {
      intent: "decline",
      endCall: false,
      kind: "ask_reason",
      reply: ja ? "承知しました。差し支えなければ、今回ご注文を見送られた理由を一言教えていただけますか？" : "No problem. If you don't mind me asking, what stopped you from finishing the order?",
      reply_en: "No problem. If you don't mind me asking, what stopped you from finishing the order?",
    };
  }
  if (QUESTION.test(utterance)) {
    const answer = ja
      ? `${f.pointsProgram}は1ポイント1円としてお使いいただけます。今回は${formatYen(f.pointsCanPayYen)}分をポイントで、残り${formatYen(f.customerWouldPayYen)}をいつものお支払い方法でお支払いいただけます。リンクをお送りしましょうか？`
      : `Each ${f.pointsProgram} point is worth ¥1 here. On this order ${formatYen(f.pointsCanPayYen)} would come from points and ${formatYen(f.customerWouldPayYen)} from your usual payment method. Shall I send the link?`;
    return {
      intent: "question",
      endCall: false,
      kind: "answer",
      reply: answer,
      reply_en: `Each ${f.pointsProgramEnglish} point is worth ¥1. ${formatYen(f.pointsCanPayYen)} from points, ${formatYen(f.customerWouldPayYen)} from your usual payment method. Shall I send the link?`,
    };
  }
  return {
    intent: "unclear",
    endCall: false,
    kind: "clarify",
    reply: ja ? "失礼しました。ポイントを適用したリンクをお送りしてもよろしいですか？" : "Sorry, I didn't catch that. Would you like me to send the link with your points applied?",
    reply_en: "Sorry, I didn't catch that. Would you like me to send the link with your points applied?",
  };
}

// ---------- model prompts ----------

const SYSTEM_BASE = `You are ReCart, ReCart Store's AI assistant for Pay with Points customers in Japan who left checkout without ordering.
You speak briefly, warmly and politely, like a helpful store assistant, never pushy. You always say you are an AI assistant at the start of a call.
Use only the facts provided. Never invent prices, points, discounts, deadlines or urgency. Never ask for card numbers, passwords, addresses or one-time codes.
If the customer asks you to stop contacting them, confirm and end. If they decline, ask once, gently, why they didn't finish, then thank them and end.
Japanese replies use polite keigo (です/ます). Amounts use the ¥ sign with thousands separators.`;

export class ReCartAgent {
  constructor({ bedrock, config }) {
    this.bedrock = bedrock;
    this.config = config;
  }

  async #useModel() {
    return this.bedrock && (await this.bedrock.available());
  }

  async planContact({ customer, purchase, offer, channel }) {
    const f = facts({ customer, purchase, offer });
    const fallback = { ...templateOpening(f, channel), source: "template", rationale: "Template wording." };
    if (!(await this.#useModel())) return fallback;
    const prompt = `Write the opening line for a ${channel === "alexa" ? "short Alexa notification spoken on an Echo device" : "phone call"} to this customer.
Facts (JSON): ${JSON.stringify(f)}
Reference wording you may improve: ${JSON.stringify(templateOpening(f, channel))}
Rules: at most 3 sentences; in the customer's language (${f.language}); mention the points program by name, what the points can pay, and what the customer would pay;
${channel === "alexa" ? 'end with the prompt: say "Alexa, finish my order" (in Japanese: 「アレクサ、注文を完了して」).' : "end by asking if you may send a link with the points applied."}
Return only JSON: {"text": "<opening in ${f.language}>", "subtitle": "<English translation>", "rationale": "<one short sentence on why this wording>"}`;
    try {
      const { json, modelId } = await this.bedrock.converseJson({ system: SYSTEM_BASE, prompt, maxTokens: 500 });
      if (typeof json.text !== "string" || !json.text.trim()) return fallback;
      return { text: json.text.trim(), subtitle: String(json.subtitle || json.text).trim(), rationale: String(json.rationale || ""), source: `bedrock:${modelId}` };
    } catch (error) {
      return { ...fallback, source: "template (bedrock error)", error: String(error.message || error) };
    }
  }

  messageText({ customer, purchase, offer, link }) {
    return templateMessage(facts({ customer, purchase, offer }), link);
  }

  async respond({ customer, purchase, offer, contact, utterance }) {
    const f = facts({ customer, purchase, offer });
    const fallback = { ...templateTurn(f, contact, utterance), source: "template" };
    const agentTurns = contact.transcript.filter((turn) => turn.role === "agent").length;
    if (agentTurns >= MAX_TURNS) {
      return { ...fallback, endCall: true, kind: fallback.kind === "send_link" ? "send_link" : "thanks" };
    }
    if (!(await this.#useModel())) return fallback;

    const history = contact.transcript.map((turn) => `${turn.role === "agent" ? "ReCart" : "Customer"}: ${turn.text}`).join("\n");
    const askedWhy = contact.transcript.some((turn) => turn.role === "agent" && turn.kind === "ask_reason");
    const prompt = `Facts (JSON): ${JSON.stringify(f)}
Conversation so far:
${history}
Customer: ${utterance}

Decide the next step and reply in ${f.language}.
- intent "accept": customer wants the link -> confirm it was sent and they can tap it; endCall true.
- intent "decline": customer says no -> ${askedWhy ? "you already asked why; thank them and end (use intent reason_given)" : "ask once, gently, why they didn't finish; endCall false"}.
- intent "reason_given": customer explained why -> thank them, say their points stay available; endCall true; set reasonCategory.
- intent "question": answer only from the facts, then ask again if you may send the link; endCall false.
- intent "opt_out": customer asks not to be contacted -> confirm and end; endCall true.
- intent "unclear": politely ask again.
reasonCategory is one of ${Object.keys(REASON_CATEGORIES).join(", ")} (only for reason_given).
Return only JSON: {"intent": "...", "reply": "<${f.language}>", "reply_en": "<English>", "endCall": true|false, "reasonCategory": "<or null>", "reasonSummary": "<short English summary or null>"}`;
    try {
      const { json, modelId } = await this.bedrock.converseJson({ system: SYSTEM_BASE, prompt, modelId: this.config.bedrockFastModelId, maxTokens: 400, temperature: 0.3 });
      const intent = String(json.intent || "");
      const valid = ["accept", "decline", "reason_given", "question", "opt_out", "unclear"];
      if (!valid.includes(intent) || typeof json.reply !== "string") return fallback;
      const kind = { accept: "send_link", decline: askedWhy ? "thanks" : "ask_reason", reason_given: "thanks", question: "answer", opt_out: "opt_out", unclear: "clarify" }[intent];
      const reasonCategory = REASON_CATEGORIES[json.reasonCategory] ? json.reasonCategory : intent === "reason_given" ? guessReason(utterance) : undefined;
      return {
        intent: intent === "decline" && askedWhy ? "reason_given" : intent,
        reply: json.reply.trim(),
        reply_en: String(json.reply_en || json.reply).trim(),
        endCall: Boolean(json.endCall) || ["accept", "reason_given", "opt_out"].includes(intent) || (intent === "decline" && askedWhy),
        kind,
        reasonCategory,
        reasonSummary: json.reasonSummary || (reasonCategory ? utterance.slice(0, 160) : undefined),
        source: `bedrock:${modelId}`,
      };
    } catch (error) {
      return { ...fallback, source: "template (bedrock error)", error: String(error.message || error) };
    }
  }

  // Summarise all collected reasons into a short insight for the points team (dashboard button).
  async summariseReasons(reasons) {
    const counts = {};
    for (const r of reasons) counts[r.category] = (counts[r.category] || 0) + 1;
    const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const fallbackText = ranked.length
      ? `Top reason: ${REASON_CATEGORIES[ranked[0][0]] || ranked[0][0]} (${ranked[0][1]} of ${reasons.length}).`
      : "No reasons collected yet.";
    if (!reasons.length || !(await this.#useModel())) return { text: fallbackText, source: "template" };
    const prompt = `These are reasons Pay with Points customers in Japan gave for leaving checkout without using their points (JSON): ${JSON.stringify(reasons.slice(-60))}
Counts by category: ${JSON.stringify(counts)}
Write 3 short bullet points for the points product team: the main pattern, one surprising detail, and one concrete product idea. Plain English, no hype. Return only JSON: {"bullets": ["...", "...", "..."]}`;
    try {
      const { json, modelId } = await this.bedrock.converseJson({ system: "You are a concise product analyst.", prompt, maxTokens: 400 });
      const bullets = Array.isArray(json.bullets) ? json.bullets.map(String).slice(0, 3) : null;
      return bullets ? { text: bullets.map((b) => `• ${b}`).join("\n"), source: `bedrock:${modelId}` } : { text: fallbackText, source: "template" };
    } catch (error) {
      return { text: fallbackText, source: "template (bedrock error)", error: String(error.message || error) };
    }
  }
}

export function programName(programId, lang = "en") {
  return PROGRAMS[programId]?.name?.[lang] || programId;
}
