// Checks for the static site (web/): the shared modules are in sync with src/, the in-browser API runs
// the whole flow on a localStorage stand-in, and web/ contains no internal names.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { SHARED, expected } from "../scripts/sync-web-lib.mjs";
import { createLocalApi } from "../web/js/local-api.mjs";

const WEB = fileURLToPath(new URL("../web/", import.meta.url));

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test("web/js/lib copies match src/ (run node scripts/sync-web-lib.mjs)", () => {
  for (const name of SHARED) assert.equal(readFileSync(join(WEB, "js/lib", name), "utf8"), expected(name), name);
});

test("static flow: checkout, leave, message with link, recovered order", async () => {
  const storage = memoryStorage();
  let t = Date.parse("2026-12-03T03:00:00Z");
  const flushed = [];
  const api = createLocalApi({ storage, now: () => t, onFlush: (events) => flushed.push(...events) });

  const { purchaseId } = await api.call("/api/cart/checkout", { customerId: "demo-hanako", items: [{ asin: "B0DEMO0001", quantity: 1 }] });
  await api.call("/api/spc/view", { purchaseId });
  api.exitSync(purchaseId, "pagehide");
  t += 9_000;
  await api.sweep();
  assert.equal((await api.call(`/api/contacts?customerId=demo-hanako`)).contacts.length, 0, "not yet abandoned");
  t += 2_000;
  await api.sweep();

  // A second tab sharing the same storage sees the message.
  const other = createLocalApi({ storage, now: () => t });
  const { contacts } = await other.call(`/api/contacts?customerId=demo-hanako`);
  assert.equal(contacts.length, 1);
  const [message] = contacts[0].messages;
  assert.match(message.link, /^\/r\.html\?t=[\w-]+$/);
  assert.ok(flushed.some((e) => e.type === "message.sent"));
  await other.sweep();
  assert.equal(other.state.contacts.size, 1, "the other tab does not contact again");

  const token = new URLSearchParams(message.link.split("?")[1]).get("t");
  const { url } = await other.call("/api/link/open", { token });
  const params = new URLSearchParams(url.split("?")[1]);
  assert.equal(params.get("apply"), "VPoints");
  const { purchase, customer } = await api.call(`/api/purchases/${params.get("purchase")}`);
  const points = customer.points.find((p) => p.program === "VPoints").usableYen;
  assert.equal(purchase.pricing.totalYen, 1840);
  assert.equal(purchase.pricing.totalYen - points, 640);

  const { order } = await api.call("/api/orders", { purchaseId: purchase.id, pointsProgram: "VPoints" });
  assert.equal(order.chargedYen, 640);
  assert.ok(order.recoveredBy);
  const m = await other.call("/api/metrics");
  assert.equal(m.live.recovered, 1);
  assert.equal(m.live.gmsRecoveredYen, 1840);
  assert.equal(m.live.byChannel.push, 1);

  // The link is one-time: after the order it no longer opens a checkout.
  await assert.rejects(api.call("/api/link/open", { token }), /already been placed/);
});

test("guardrails still apply in the browser: no consent means no message", async () => {
  const api = createLocalApi({ storage: memoryStorage() });
  const { purchaseId } = await api.call("/api/cart/checkout", { customerId: "demo-kenji", items: [{ asin: "B0DEMO0002", quantity: 1 }] });
  await api.call("/api/demo/abandon-now", { purchaseId });
  const m = await api.call("/api/metrics");
  assert.equal(m.live.dropOffs, 1);
  assert.equal(m.live.contacted, 0);
  assert.equal(m.live.skippedByReason.no_marketing_consent, 1);
});

test("simulated batch keeps only totals in storage", async () => {
  const storage = memoryStorage();
  const api = createLocalApi({ storage });
  await api.call("/api/demo/simulate", { count: 300, seed: 7 });
  const m = await api.call("/api/metrics");
  assert.equal(m.simulated.dropOffs, 300);
  assert.ok(m.simulated.recovered > 0);
  assert.equal(m.live.dropOffs, 0);
  assert.ok(storage.getItem("recart.state.v1").length < 20_000);
});

test("web/ has noindex, the footer, and no internal names", () => {
  const banned = /\b(SWP|PayStation|RAISe|Midway|corp\.amazon|amazon\.dev|a2z\.com|Isengard|ShopWithPoints)\b|\b\d{12}\b|\+81-\d|ap-south-1|us-west-2/i;
  for (const file of files(WEB)) {
    const text = readFileSync(file, "utf8");
    if (file.endsWith(".html")) {
      assert.match(text, /<meta name="robots" content="noindex,nofollow">/, file);
      assert.match(text, /Hackathon demo · not affiliated with a real store · synthetic data/, file);
    }
    assert.doesNotMatch(text, banned, file);
  }
});

test("drop-off rules: a quiet checkout tab never counts; a paused one waits until the shopper leaves again", async () => {
  const storage = memoryStorage();
  let t = Date.parse("2026-12-03T03:00:00Z");
  const api = createLocalApi({ storage, now: () => t });
  const { purchaseId } = await api.call("/api/cart/checkout", { customerId: "demo-hanako", items: [{ asin: "B0DEMO0001", quantity: 1 }] });
  await api.call("/api/spc/view", { purchaseId });
  t += 120_000; // no heartbeats (background tab, phone asleep): still on checkout
  await api.sweep();
  assert.equal((await api.call(`/api/purchases/${purchaseId}`)).purchase.status, "active");

  api.exitSync(purchaseId, "pagehide"); // left for the points page...
  assert.equal((await api.call("/api/spc/pause", { purchaseId })).status, "active"); // ...which pauses it
  t += 60_000;
  await api.sweep();
  assert.equal((await api.call(`/api/purchases/${purchaseId}`)).purchase.status, "active", "paused, not abandoned");

  await api.call("/api/spc/exit", { purchaseId, how: "went-to-home" }); // then went home
  t += 10_000;
  await api.sweep();
  assert.equal((await api.call(`/api/purchases/${purchaseId}`)).purchase.status, "abandoned");
});
