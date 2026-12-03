// Picks the points program that gives the customer the biggest discount on this order, and says why.
// Rules, not a model: the discount is arithmetic and must never be made up.
//   1. biggest discount (points the order can use x yen per point)
//   2. tie: the points that expire soonest (use them before they are lost)
//   3. tie: the bigger balance
const yen = (n) => `¥${Math.round(n).toLocaleString("en-US")}`;
const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Tokyo" });

export function chooseBestPoints(accounts, totalYen) {
  const options = (accounts || [])
    .filter((a) => a.available > 0)
    .map((a) => {
      const perPoint = a.yenPerPoint > 0 ? a.yenPerPoint : 1;
      const usablePoints = Math.min(a.available, Math.floor(totalYen / perPoint));
      return { ...a, perPoint, usablePoints, discountYen: usablePoints * perPoint, expiresMs: a.expiresAt ? Date.parse(a.expiresAt) : Infinity };
    })
    .filter((o) => o.discountYen > 0)
    .sort((x, y) => y.discountYen - x.discountYen || x.expiresMs - y.expiresMs || y.available - x.available);
  if (!options.length) return null;
  const [best, ...rest] = options;
  const tied = rest.filter((o) => o.discountYen === best.discountYen);
  const covers = best.discountYen >= totalYen ? `covers the whole ${yen(totalYen)} order` : `covers ${yen(best.discountYen)} of the ${yen(totalYen)} order`;
  let reason;
  if (!rest.length) reason = `${best.programName} ${covers}. It is the only points program with a balance.`;
  else if (!tied.length) reason = `${best.programName} ${covers}, the biggest discount of the ${options.length} programs (next best: ${rest[0].programName}, ${yen(rest[0].discountYen)}).`;
  else if (best.expiresMs !== tied[0].expiresMs && Number.isFinite(best.expiresMs)) reason = `${best.programName} and ${tied.map((t) => t.programName).join(", ")} give the same discount (${yen(best.discountYen)}); ${best.programName} expire on ${day(best.expiresAt)}, so use them first.`;
  else reason = `${best.programName} ${covers}; it ties with ${tied.map((t) => t.programName).join(", ")} and has the bigger balance.`;
  const shape = (o) => ({ pointsProgramName: o.programName, pointsAvailable: o.available, pointsToUse: o.usablePoints, pointsValue: { amount: o.discountYen, currency: "JPY" }, ...(o.expiresAt ? { expiresAt: o.expiresAt } : {}) });
  return { best: shape(best), alternatives: rest.map(shape), reason, remainingToPay: { amount: Math.max(0, totalYen - best.discountYen), currency: "JPY" } };
}
