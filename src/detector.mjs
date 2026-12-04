// Drop-off detection for Single Page Checkout sessions.
//
// Lifecycle of a purchase:
//   active    SPC page is open and sending heartbeats
//   exited    the page went away (pagehide / tab closed / heartbeats stopped)
//   abandoned exited and still not placed after abandonAfterSeconds  -> CheckoutAbandoned
//   placed    the order was placed (any time; cancels the abandonment)
//
// The check is a sweep over all purchases against the clock, so it is deterministic in tests.
// In production the same rule would run on the real signal: a Checkout purchase that was created
// but never placed (see docs/research-signals-policy.md).

export class DropOffDetector {
  constructor({ state, config, onAbandoned = () => {} }) {
    this.state = state;
    this.config = config;
    this.onAbandoned = onAbandoned;
    this.timer = null;
  }

  start(intervalMs = 1000) {
    this.stop();
    this.timer = setInterval(() => this.sweep(), intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // SPC page opened or refreshed. Creates the purchase on first sight.
  view({ purchaseId, customerId, source = "demo", pricing, items = [], external = null }) {
    const now = this.state.now();
    let purchase = purchaseId ? this.state.purchases.get(purchaseId) : undefined;
    if (!purchase) {
      purchase = {
        id: purchaseId || this.state.newId("pur"),
        customerId,
        source,
        items,
        pricing,
        external, // { host, purchaseId, url } when the SPC page is a real Checkout page seen by the extension
        status: "active",
        createdAt: now,
        lastSeenAt: now,
        exitedAt: null,
        abandonedAt: null,
        placedAt: null,
        pointsApplied: null,
        recoveredBy: null,
        recoveredFromPurchaseId: null,
      };
      this.state.purchases.set(purchase.id, purchase);
      this.state.emit("checkout.viewed", { purchaseId: purchase.id, customerId, source, totalYen: pricing?.totalYen ?? null });
    } else {
      if (purchase.status === "placed") return purchase;
      if (pricing) purchase.pricing = pricing;
      if (items.length) purchase.items = items;
      if (purchase.status !== "active") {
        this.state.emit("checkout.returned", { purchaseId: purchase.id, customerId: purchase.customerId, from: purchase.status });
      }
      purchase.status = "active";
      purchase.lastSeenAt = now;
      purchase.exitedAt = null;
    }
    return purchase;
  }

  heartbeat(purchaseId) {
    const purchase = this.state.purchases.get(purchaseId);
    if (!purchase || purchase.status === "placed" || purchase.status === "abandoned") return purchase;
    purchase.lastSeenAt = this.state.now();
    if (purchase.status === "exited") {
      purchase.status = "active";
      purchase.exitedAt = null;
    }
    return purchase;
  }

  exit(purchaseId, how = "pagehide") {
    const purchase = this.state.purchases.get(purchaseId);
    if (!purchase || purchase.status !== "active") return purchase;
    purchase.status = "exited";
    purchase.exitedAt = this.state.now();
    this.state.emit("checkout.exited", { purchaseId, customerId: purchase.customerId, how });
    return purchase;
  }

  // The shopper left checkout for another store page that doesn't count as a drop-off (for example to
  // link a points program). Cancels the pending drop-off until they leave again.
  pause(purchaseId) {
    const purchase = this.state.purchases.get(purchaseId);
    if (!purchase || purchase.status !== "exited") return purchase;
    purchase.status = "active";
    purchase.exitedAt = null;
    purchase.lastSeenAt = this.state.now();
    this.state.emit("checkout.paused", { purchaseId, customerId: purchase.customerId });
    return purchase;
  }

  placed(purchaseId, { pointsApplied = null } = {}) {
    const purchase = this.state.purchases.get(purchaseId);
    if (!purchase || purchase.status === "placed") return purchase;
    purchase.status = "placed";
    purchase.placedAt = this.state.now();
    purchase.pointsApplied = pointsApplied;
    return purchase;
  }

  sweep() {
    const now = this.state.now();
    const abandonMs = this.config.abandonAfterSeconds * 1000;
    const heartbeatMs = this.config.heartbeatTimeoutSeconds * 1000;
    for (const purchase of this.state.purchases.values()) {
      // heartbeatTimeoutSeconds 0 turns this off: only an explicit exit (tab closed, left the page) counts.
      if (heartbeatMs > 0 && purchase.status === "active" && now - purchase.lastSeenAt >= heartbeatMs) {
        purchase.status = "exited";
        purchase.exitedAt = purchase.lastSeenAt;
        this.state.emit("checkout.exited", { purchaseId: purchase.id, customerId: purchase.customerId, how: "heartbeat-timeout" });
      }
      if (purchase.status === "exited" && now - purchase.exitedAt >= abandonMs) {
        purchase.status = "abandoned";
        purchase.abandonedAt = now;
        this.state.emit("checkout.abandoned", {
          purchaseId: purchase.id,
          customerId: purchase.customerId,
          totalYen: purchase.pricing?.totalYen ?? null,
          source: purchase.source,
        });
        try {
          const result = this.onAbandoned(purchase);
          if (result && typeof result.catch === "function") {
            result.catch((error) => this.state.emit("recart.error", { purchaseId: purchase.id, message: String(error?.message || error) }));
          }
        } catch (error) {
          this.state.emit("recart.error", { purchaseId: purchase.id, message: String(error?.message || error) });
        }
      }
    }
  }
}
