// Browser version of src/orchestrator.mjs: the same flow (drop-off -> eligibility -> agent -> link ->
// recovered order) without real phone calls or texts. With config.inAppMessages the customer is
// reached by an in-page message (toast + inbox); without it (the batch simulator) the voice, Alexa
// and message paths run exactly as on the server, with customer behaviour simulated.

import { findCustomer } from "./fixtures.mjs";
import { decideContact } from "./eligibility.mjs";
import { bestPointsOffer, priceCart } from "./points.mjs";
import { randomId } from "./state.mjs";

export class Orchestrator {
  constructor({ state, config, agent, detector }) {
    this.state = state;
    this.config = config;
    this.agent = agent;
    this.detector = detector;
  }

  get optedOut() {
    if (!this.state.optedOut) this.state.optedOut = new Set();
    return this.state.optedOut;
  }

  contactsFor(customerId) {
    return [...this.state.contacts.values()].filter((c) => c.customerId === customerId);
  }

  #customer(customerId) {
    const base = findCustomer(customerId);
    if (!base) return null;
    if (!this.optedOut.has(customerId)) return base;
    return { ...base, consent: { ...base.consent, marketingContact: false } };
  }

  async onAbandoned(purchase) {
    const customer = this.#customer(purchase.customerId);
    if (!customer) {
      this.state.emit("recart.skipped", { purchaseId: purchase.id, customerId: purchase.customerId, reason: "unknown_customer" });
      return null;
    }
    const decision = decideContact({
      customer,
      purchase,
      contactsForCustomer: this.contactsFor(customer.id),
      config: this.config,
      now: this.state.now(),
    });
    const contact = {
      id: this.state.newId("con"),
      purchaseId: purchase.id,
      customerId: customer.id,
      customerName: customer.name,
      language: customer.language,
      createdAt: this.state.now(),
      status: decision.contact ? "planned" : "skipped",
      skipReason: decision.contact ? null : decision.reason,
      channel: decision.channel || null,
      linkChannel: decision.linkChannel || null,
      offer: decision.offer || null,
      opening: null,
      transcript: [],
      messages: [],
      reason: null,
      linkToken: null,
      recoveredOrderId: null,
    };
    this.state.contacts.set(contact.id, contact);
    if (!decision.contact) {
      this.state.emit("recart.skipped", { contactId: contact.id, purchaseId: purchase.id, customerId: customer.id, reason: decision.reason });
      return contact;
    }

    if (this.config.inAppMessages) {
      // Static demo: no calls or texts. The reminder arrives as an in-page message with the link;
      // the channel the rules chose is kept so the inbox can show how it would really arrive.
      contact.plannedChannel = decision.channel;
      contact.plannedLinkChannel = decision.linkChannel;
      contact.channel = "push";
      contact.linkChannel = "push";
      this.state.emit("recart.planning", { contactId: contact.id, customerId: customer.id, channel: contact.channel, offer: contact.offer });
      const text = this.agent.messageText({ customer, purchase, offer: decision.offer, link: "" }).replace(/[:：]\s*$/, "");
      contact.opening = { text, subtitle: text, source: "template" };
      this.state.emit("recart.planned", { contactId: contact.id, customerId: customer.id, channel: contact.channel, source: "template", text });
      this.sendLink(contact, { reason: "in_app" });
      return contact;
    }

    this.state.emit("recart.planning", { contactId: contact.id, customerId: customer.id, channel: contact.channel, offer: contact.offer });
    const opening = await this.agent.planContact({ customer, purchase, offer: decision.offer, channel: contact.channel });
    contact.opening = opening;
    this.state.emit("recart.planned", { contactId: contact.id, customerId: customer.id, channel: contact.channel, source: opening.source, text: opening.text, subtitle: opening.subtitle });

    if (contact.channel === "voice") {
      contact.status = "ringing";
      this.state.emit("call.incoming", { contactId: contact.id, customerId: customer.id, customerName: customer.name });
    } else if (contact.channel === "alexa") {
      contact.status = "notified";
      this.state.emit("alexa.notification", { contactId: contact.id, customerId: customer.id, text: opening.text, subtitle: opening.subtitle });
    } else {
      this.sendLink(contact);
    }
    return contact;
  }

  get(contactId) {
    const contact = this.state.contacts.get(contactId);
    if (!contact) throw Object.assign(new Error("Unknown contact"), { status: 404 });
    return contact;
  }

  #context(contact) {
    const customer = this.#customer(contact.customerId);
    const purchase = this.state.purchases.get(contact.purchaseId);
    return { customer, purchase, offer: contact.offer };
  }

  #say(contact, turn) {
    const entry = { at: this.state.now(), ...turn };
    contact.transcript.push(entry);
    this.state.emit("call.turn", { contactId: contact.id, customerId: contact.customerId, turn: entry });
    return entry;
  }

  answerCall(contactId) {
    const contact = this.get(contactId);
    if (contact.status !== "ringing") return contact;
    contact.status = "in_progress";
    this.#say(contact, { role: "agent", kind: "opening", text: contact.opening.text, text_en: contact.opening.subtitle, source: contact.opening.source });
    return contact;
  }

  missedCall(contactId) {
    const contact = this.get(contactId);
    if (contact.status !== "ringing") return contact;
    contact.status = "no_answer";
    this.state.emit("call.missed", { contactId, customerId: contact.customerId });
    const { customer } = this.#context(contact);
    if (customer?.consent?.sms) this.sendLink(contact, { reason: "missed_call" });
    return contact;
  }

  async customerSays(contactId, utterance) {
    const contact = this.get(contactId);
    if (contact.status !== "in_progress") throw Object.assign(new Error(`Call is not in progress (status ${contact.status})`), { status: 409 });
    const text = String(utterance || "").trim().slice(0, 500);
    if (!text) throw Object.assign(new Error("Empty utterance"), { status: 400 });
    this.#say(contact, { role: "customer", text });
    const { customer, purchase, offer } = this.#context(contact);
    const result = await this.agent.respond({ customer, purchase, offer, contact, utterance: text });
    this.#say(contact, { role: "agent", kind: result.kind, text: result.reply, text_en: result.reply_en, source: result.source, intent: result.intent });

    if (result.intent === "accept") {
      contact.status = "accepted";
      contact.acceptedAt = this.state.now();
      this.sendLink(contact);
    } else if (result.intent === "opt_out") {
      contact.status = "opted_out";
      this.optedOut.add(contact.customerId);
      this.state.emit("recart.opted_out", { contactId, customerId: contact.customerId });
    } else if (result.intent === "reason_given") {
      contact.status = "declined";
      this.#recordReason(contact, result.reasonCategory || "other", result.reasonSummary || text);
    } else if (result.endCall && contact.status === "in_progress") {
      contact.status = "ended";
    }
    if (result.endCall) this.state.emit("call.ended", { contactId, customerId: contact.customerId, status: contact.status });
    return { contact, result };
  }

  hangUp(contactId) {
    const contact = this.get(contactId);
    if (contact.status === "in_progress") {
      contact.status = "ended";
      this.state.emit("call.ended", { contactId, customerId: contact.customerId, status: contact.status, how: "hang_up" });
    }
    return contact;
  }

  alexaAction(contactId, action) {
    const contact = this.get(contactId);
    if (contact.status !== "notified") return contact;
    contact.alexaAction = action;
    if (action === "finish") {
      contact.status = "accepted";
      contact.acceptedAt = this.state.now();
      this.sendLink(contact, { reason: "alexa_finish" });
    } else {
      contact.status = "dismissed";
      this.state.emit("alexa.dismissed", { contactId, customerId: contact.customerId });
    }
    return contact;
  }

  #recordReason(contact, category, summary) {
    contact.reason = { category, summary, at: this.state.now() };
    this.state.emit("recart.reason", { contactId: contact.id, customerId: contact.customerId, category, summary });
  }

  // "Not now" answer from the inbox message ("why didn't you finish?").
  recordSurvey(contactId, category, summary = "") {
    const contact = this.get(contactId);
    if (contact.status === "link_sent" || contact.status === "clicked") contact.status = "declined";
    this.#recordReason(contact, category, summary);
    return contact;
  }

  // One-time link: /r.html?t=<token>. Opening it reopens checkout with the points applied.
  sendLink(contact, { reason = "accepted" } = {}) {
    const { customer, purchase, offer } = this.#context(contact);
    const token = randomId();
    const expiresAt = this.state.now() + this.config.linkTtlHours * 3600 * 1000;
    this.state.links.set(token, { token, contactId: contact.id, purchaseId: purchase.id, createdAt: this.state.now(), expiresAt, usedAt: null });
    contact.linkToken = token;
    const link = `/r.html?t=${token}`;
    const text = this.agent.messageText({ customer, purchase, offer, link });
    const message = { channel: contact.linkChannel || "sms", text, link, at: this.state.now(), reason };
    if (customer.language === "ja") message.text_en = this.agent.messageText({ customer: { ...customer, language: "en" }, purchase, offer, link });
    contact.messages.push(message);
    contact.status = "link_sent";
    this.state.emit("message.sent", { contactId: contact.id, customerId: contact.customerId, ...message });
    return message;
  }

  openLink(token) {
    const link = this.state.links.get(token);
    if (!link) throw Object.assign(new Error("This link is not valid."), { status: 404 });
    if (this.state.now() > link.expiresAt) throw Object.assign(new Error("This link has expired."), { status: 410 });
    const contact = this.get(link.contactId);
    const original = this.state.purchases.get(link.purchaseId);
    if (link.usedAt && link.freshPurchaseId) {
      // Opened before: go back to the same checkout rather than starting another one.
      const fresh = this.state.purchases.get(link.freshPurchaseId);
      if (fresh && fresh.status !== "placed") return { url: this.#spcUrl(fresh, contact) };
      if (fresh?.status === "placed") throw Object.assign(new Error("This order has already been placed."), { status: 410 });
    }
    link.usedAt = link.usedAt || this.state.now();
    if (contact.status !== "recovered") contact.status = "clicked";
    this.state.emit("link.opened", { contactId: contact.id, customerId: contact.customerId });

    const pricing = original.items.length ? priceCart(original.items.map((l) => ({ asin: l.asin, quantity: l.quantity }))) : original.pricing;
    const fresh = this.detector.view({ customerId: original.customerId, source: "recart-link", pricing, items: original.items });
    fresh.recoveredFromPurchaseId = original.id;
    fresh.recoveredBy = contact.id;
    link.freshPurchaseId = fresh.id;
    return { url: this.#spcUrl(fresh, contact) };
  }

  #spcUrl(fresh, contact) {
    const program = contact.offer?.program || "";
    return `/store/spc.html?purchase=${encodeURIComponent(fresh.id)}&apply=${encodeURIComponent(program)}&recart=${encodeURIComponent(contact.id)}`;
  }

  // pointsYen: how much of the points balance the customer chose to use (optional; default all usable).
  placeOrder({ purchaseId, pointsProgram = "", pointsYen = null }) {
    const purchase = this.state.purchases.get(purchaseId);
    if (!purchase) throw Object.assign(new Error("Unknown purchase"), { status: 404 });
    if (purchase.status === "placed") return this.state.orders.get(purchase.orderId);
    const customer = this.#customer(purchase.customerId);
    const totalYen = purchase.pricing?.totalYen ?? 0;
    let pointsApplied = null;
    if (pointsProgram && customer) {
      const account = customer.points.find((p) => p.program === pointsProgram);
      const offer = account ? bestPointsOffer({ points: [account] }, totalYen) : null;
      const chosen = pointsYen == null ? offer?.usableYen : Math.max(0, Math.min(offer?.usableYen || 0, Math.floor(Number(pointsYen) || 0)));
      if (offer && chosen > 0) pointsApplied = { program: pointsProgram, yen: chosen };
    }
    this.detector.placed(purchaseId, { pointsApplied });
    if (!purchase.recoveredBy) {
      const windowMs = this.config.linkTtlHours * 3600 * 1000;
      const clicked = this.contactsFor(purchase.customerId)
        .filter((c) => c.status === "clicked")
        .find((c) => {
          const link = c.linkToken && this.state.links.get(c.linkToken);
          return link?.usedAt && this.state.now() - link.usedAt <= windowMs;
        });
      if (clicked) purchase.recoveredBy = clicked.id;
    }
    const order = {
      id: `D01-${Math.floor(1000000 + Math.random() * 8999999)}-${Math.floor(1000000 + Math.random() * 8999999)}`,
      purchaseId,
      customerId: purchase.customerId,
      totalYen,
      pointsYen: pointsApplied?.yen || 0,
      chargedYen: totalYen - (pointsApplied?.yen || 0),
      pointsProgram: pointsApplied?.program || null,
      placedAt: this.state.now(),
      recoveredBy: purchase.recoveredBy || null,
      items: purchase.items,
    };
    purchase.orderId = order.id;
    this.state.orders.set(order.id, order);
    if (purchase.recoveredBy) {
      const contact = this.state.contacts.get(purchase.recoveredBy);
      if (contact) {
        contact.status = "recovered";
        contact.recoveredOrderId = order.id;
      }
      this.state.emit("order.recovered", { orderId: order.id, purchaseId, contactId: purchase.recoveredBy, customerId: order.customerId, totalYen, pointsYen: order.pointsYen });
    } else {
      this.state.emit("order.placed", { orderId: order.id, purchaseId, customerId: order.customerId, totalYen, pointsYen: order.pointsYen });
    }
    return order;
  }
}
