// A ready-made sentence about the points, in the customer's language. Ayush's voice workflow writes the real
// spoken line from the event's facts with its own LLM; this is only a fallback it can use or ignore.

const fmt = (n) => Math.round(n).toLocaleString("en-US");

function template(locale, f) {
  if (locale === "ja-JP") return `${f.program}${fmt(f.discount)}円分を使うと、${fmt(f.total)}円のご注文が${fmt(f.remaining)}円になります。`;
  if (locale === "hi-IN") return `आपके ${f.program} से ¥${fmt(f.discount)} की छूट मिलेगी, तो ¥${fmt(f.total)} का ऑर्डर सिर्फ़ ¥${fmt(f.remaining)} में हो जाएगा।`;
  return `You can use ¥${fmt(f.discount)} of your ${f.program} on this order, so the ¥${fmt(f.total)} order comes to just ¥${fmt(f.remaining)}.`;
}

export async function customerMessage({ locale, suggestion, totalYen }) {
  if (!suggestion) return null;
  const f = { program: suggestion.pointsProgramName, discount: suggestion.pointsValue.amount, total: totalYen, remaining: suggestion.remainingToPay?.amount ?? Math.max(0, totalYen - suggestion.pointsValue.amount) };
  return { locale, text: template(locale, f), generatedBy: "template" };
}
