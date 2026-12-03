// The sentence the voice agent can say about the points. Claude writes it in the customer's language from
// the facts only; if it adds any number that isn't in the facts, or Bedrock is unavailable, use a template.
import { claude } from "./bedrock.js";

const LANG = { "ja-JP": "Japanese", "en-US": "English", "hi-IN": "Hindi" };
const fmt = (n) => Math.round(n).toLocaleString("en-US");

function template(locale, f) {
  if (locale === "ja-JP") return `${f.program}${fmt(f.discount)}円分を使うと、${fmt(f.total)}円のご注文が${fmt(f.remaining)}円になります。`;
  if (locale === "hi-IN") return `आपके ${f.program} से ¥${fmt(f.discount)} की छूट मिलेगी, तो ¥${fmt(f.total)} का ऑर्डर सिर्फ़ ¥${fmt(f.remaining)} में हो जाएगा।`;
  return `You can use ¥${fmt(f.discount)} of your ${f.program} on this order, so the ¥${fmt(f.total)} order comes to just ¥${fmt(f.remaining)}.`;
}

export async function customerMessage({ locale, suggestion, totalYen, oidcToken }) {
  if (!suggestion) return null;
  const f = { program: suggestion.pointsProgramName, available: suggestion.pointsAvailable, discount: suggestion.pointsValue.amount, total: totalYen, remaining: suggestion.remainingToPay?.amount ?? Math.max(0, totalYen - suggestion.pointsValue.amount) };
  const fallback = { locale, text: template(locale, f), generatedBy: "template" };
  const language = LANG[locale] || "English";
  const out = await claude({
    oidcToken,
    system: `You write ONE short, warm sentence (max 30 words) that a phone agent says to a shopper who left checkout, telling them their points can pay for part or all of the order. Write in ${language}. Use only the facts given. Do not add any other numbers, dates, offers or promises. Write amounts in yen with the ¥ sign or 円. No greeting, no quotes.`,
    prompt: `Facts: points program = ${f.program}; points available = ${fmt(f.available)}; order total = ¥${fmt(f.total)}; points discount = ¥${fmt(f.discount)}; left to pay = ¥${fmt(f.remaining)}. Why this program: ${suggestion.selectionReason}`,
  });
  if (!out.text) return { ...fallback, note: String(out.error).slice(0, 400) };
  const allowed = new Set([f.available, f.discount, f.total, f.remaining, suggestion.pointsToUse].map((n) => String(Math.round(n))));
  const numbers = (out.text.replace(/(\d),(\d)/g, "$1$2").match(/\d+/g) || []);
  if (numbers.some((n) => !allowed.has(n))) return { ...fallback, note: "model used a number not in the facts" };
  return { locale, text: out.text.replace(/^["“]|["”]$/g, "").slice(0, 300), generatedBy: out.model };
}
