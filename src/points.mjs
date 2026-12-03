import { PROGRAMS, SHIPPING_YEN, FREE_SHIPPING_FROM_YEN, findProduct } from "./fixtures.mjs";

// Order maths for a cart: [{ asin, quantity }] -> subtotal, shipping, total.
export function priceCart(items) {
  const lines = items.map((item) => {
    const product = findProduct(item.asin);
    if (!product) throw new Error(`Unknown product ${item.asin}`);
    const quantity = Math.max(1, Math.floor(item.quantity || 1));
    return { asin: product.asin, title: product.title, image: product.image, unitPriceYen: product.priceYen, quantity, lineTotalYen: product.priceYen * quantity };
  });
  const subtotalYen = lines.reduce((sum, line) => sum + line.lineTotalYen, 0);
  const shippingYen = lines.length === 0 || subtotalYen >= FREE_SHIPPING_FROM_YEN ? 0 : SHIPPING_YEN;
  return { lines, subtotalYen, shippingYen, totalYen: subtotalYen + shippingYen };
}

// How much one points account can pay for an order. Points are worth yenPerPoint each and
// can never pay more than the order total (the same cap the points plugin applies).
export function usableYen(account, totalYen) {
  const program = PROGRAMS[account.program];
  if (!program) return 0;
  return Math.max(0, Math.min(Math.floor(account.balance * program.yenPerPoint), totalYen));
}

// Rank the customer's points accounts by how much of this order each one can pay.
// Returns null when no account can pay anything.
export function bestPointsOffer(customer, totalYen) {
  const options = (customer.points || [])
    .map((account) => ({ program: account.program, balance: account.balance, usableYen: usableYen(account, totalYen) }))
    .filter((option) => option.usableYen > 0)
    .sort((a, b) => b.usableYen - a.usableYen);
  if (options.length === 0) return null;
  const best = options[0];
  return {
    program: best.program,
    programName: PROGRAMS[best.program].name,
    balance: best.balance,
    usableYen: best.usableYen,
    remainingYen: totalYen - best.usableYen,
    coversWholeOrder: best.usableYen >= totalYen,
    alternatives: options.slice(1),
  };
}

export function formatYen(amount) {
  return `¥${Math.round(amount).toLocaleString("en-US")}`;
}
