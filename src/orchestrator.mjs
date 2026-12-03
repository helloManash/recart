// Wires the flow together: drop-off -> eligibility -> agent -> channel -> link -> recovered order.

import { randomUUID } from "node:crypto";
import { findCustomer } from "./fixtures.mjs";
import { decideContact } from "./eligibility.mjs";
import { eum } from "./channels/eum.mjs";
import { elevenLabsReady, startCall, getConversation, callOutcome } from "./channels/elevenlabs.mjs";
import { bestPointsOffer, priceCart } from "./points.mjs";

export class Orchestrator {
  constructor({ state, config, agent, detector }) {
    this.state = state;
    this.config = config;
    this.agent = agent;
    this.detector = detector;
    this.optedOut = new Set();
    state.bus.on("event", (event) => {
      if (event.type === "demo.reset") this.optedOut.clear();
    });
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

    // The demo customer tied to a real phone gets a real text message instead of a simulated call.
    // With ElevenLabs set up, that customer gets a real phone call; otherwise a real text.
    const realCall = this.#realSms(customer) && elevenLabsReady(this.config) && customer.consent?.voiceCalls;
    if (this.#realSms(customer) && !realCall) {
      contact.channel = "sms";
      contact.linkChannel = "sms";
    }
    this.state.emit("recart.planning", { contactId: contact.id, customerId: customer.id, channel: contact.channel, offer: contact.offer });
    const opening = await this.agent.planContact({ customer, purchase, offer: decision.offer, channel: contact.channel });
    contact.opening = opening;
    this.state.emit("recart.planned", { contactId: contact.id, customerId: customer.id, channel: contact.channel, source: opening.source, text: opening.text, subtitle: opening.subtitle });

    if (realCall) {
      contact.channel = "voice";
      contact.linkChannel = "sms";
      this.#placeRealCall(contact, { customer, purchase, offer: decision.offer });
    } else if (contact.channel === "voice") {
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
    // A missed call falls back to a message, but only on a channel the customer allowed.
    const { customer } = this.#context(contact);
    if (customer?.consent?.sms) this.sendLink(contact, { reason: "missed_call" });
    return contact;
  }

  async customerSays(contactId, utterance) {
    const contact = this.get(contactId);
    if (!["in_progress"].includes(contact.status)) throw Object.assign(new Error(`Call is not in progress (status ${contact.status})`), { status: 409 });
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

  // Alexa: the customer either asks to finish the order or dismisses the notification.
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

  // Survey answer from the landing page or SMS ("why didn't you finish?").
  recordSurvey(contactId, category, summary = "") {
    const contact = this.get(contactId);
    this.#recordReason(contact, category, summary);
    return contact;
  }

  sendLink(contact, { reason = "accepted" } = {}) {
    const { customer, purchase, offer } = this.#context(contact);
    const token = randomUUID();
    const expiresAt = this.state.now() + this.config.linkTtlHours * 3600 * 1000;
    this.state.links.set(token, { token, contactId: contact.id, purchaseId: purchase.id, createdAt: this.state.now(), expiresAt, usedAt: null });
    contact.linkToken = token;
    const link = `/r/${token}`;
    const text = this.agent.messageText({ customer, purchase, offer, link });
    const message = { channel: contact.linkChannel || "sms", text, link, at: this.state.now(), reason };
    contact.messages.push(message);
    contact.status = "link_sent";
    this.state.emit("message.sent", { contactId: contact.id, customerId: contact.customerId, ...message });
    if (this.#realSms(customer)) this.#sendRealSms(contact, message, { customer, purchase, offer });
    return message;
  }

  async #placeRealCall(contact, { customer, purchase, offer }) {
    const variables = {
      customer_name: customer.name,
      items: purchase.items.map((i) => `${i.title.en} x${i.quantity}`).join(", ").slice(0, 200),
      total_yen: String(purchase.pricing.totalYen),
      points_program: offer?.programName?.en || "points",
      points_yen: String(offer?.usableYen || 0),
      pay_yen: String(offer?.remainingYen ?? purchase.pricing.totalYen),
    };
    try {
      const r = await startCall(this.config, { to: this.config.realSmsTo, variables });
      contact.status = "ringing";
      contact.call = { provider: "elevenlabs", conversationId: r.conversation_id || r.conversationId, callSid: r.callSid || r.call_sid || r.sip_call_id };
      this.state.emit("call.placed", { contactId: contact.id, customerId: contact.customerId, provider: "elevenlabs" });
    } catch (error) {
      contact.call = { provider: "elevenlabs", error: String(error.message).slice(0, 200) };
      this.state.emit("call.failed", { contactId: contact.id, error: contact.call.error });
      this.sendLink(contact, { reason: "call_failed" }); // fall back to the text message
      return;
    }
    // Poll until the call ends (up to 10 minutes), then act on what the customer said.
    for (let i = 0; i < 120 && contact.call.conversationId; i += 1) {
      await new Promise((r) => setTimeout(r, 5000));
      let outcome;
      try {
        outcome = callOutcome(await getConversation(this.config, contact.call.conversationId));
      } catch {
        continue;
      }
      if (!outcome.done) continue;
      contact.transcript = outcome.transcript;
      contact.call.summary = outcome.summary;
      this.state.emit("call.ended", { contactId: contact.id, customerId: contact.customerId, summary: outcome.summary });
      if (outcome.optOut) {
        contact.status = "opted_out";
        this.state.emit("recart.opted_out", { contactId: contact.id, customerId: contact.customerId });
      } else if (outcome.wantsLink) {
        contact.acceptedAt = this.state.now();
        this.sendLink(contact, { reason: "accepted_on_call" });
      } else {
        contact.status = "declined";
        contact.reason = outcome.reason ? { text: outcome.reason, category: "other" } : null;
        this.state.emit("recart.reason", { contactId: contact.id, customerId: contact.customerId, text: outcome.reason });
      }
      return;
    }
  }

  #realSms(customer) {
    return Boolean(this.config.realSmsTo && customer?.id === this.config.realSmsCustomer && customer?.consent?.sms);
  }

  // Short English text keeps it to one or two SMS segments.
  async #sendRealSms(contact, message, { customer, purchase, offer }) {
    const url = `${this.config.publicBase || `http://127.0.0.1:${this.config.port}`}${message.link}`;
    const total = purchase.pricing.totalYen;
    const body = offer
      ? `Amazon.co.jp demo: ${customer.name}, your ${offer.programName.en} can pay Y${offer.usableYen.toLocaleString("en-US")} of your Y${total.toLocaleString("en-US")} order, so you'd pay Y${offer.remainingYen.toLocaleString("en-US")}. Finish here: ${url}`
      : `Amazon.co.jp demo: your items are waiting. Finish here: ${url}`;
    try {
      const r = await eum("SendTextMessage", { DestinationPhoneNumber: this.config.realSmsTo, MessageType: "TRANSACTIONAL", MessageBody: body }, { region: this.config.smsRegion, profile: this.config.awsProfile });
      message.delivery = { provider: "aws-eum", messageId: r.MessageId };
      this.state.emit("message.delivered", { contactId: contact.id, customerId: contact.customerId, provider: "aws-eum" });
    } catch (error) {
      message.delivery = { provider: "aws-eum", error: String(error.message).slice(0, 200) };
      this.state.emit("message.failed", { contactId: contact.id, customerId: contact.customerId, error: message.delivery.error });
    }
  }

  // The customer tapped the link. Returns where to send the browser.
  openLink(token) {
    const link = this.state.links.get(token);
    if (!link) throw Object.assign(new Error("This link is not valid."), { status: 404 });
    if (this.state.now() > link.expiresAt) throw Object.assign(new Error("This link has expired."), { status: 410 });
    const contact = this.get(link.contactId);
    const original = this.state.purchases.get(link.purchaseId);
    link.usedAt = link.usedAt || this.state.now();
    if (contact.status !== "recovered") contact.status = "clicked";
    this.state.emit("link.opened", { contactId: contact.id, customerId: contact.customerId });

    const mode = original.source === "extension" ? this.config.linkMode : "local";
    if (mode !== "local") {
      const base = this.config.externalBase || (original.external?.host ? `https://${original.external.host}` : "");
      if (!base) throw Object.assign(new Error("RECART_EXTERNAL_BASE is not set for external links."), { status: 500 });
      if (mode === "purchase" && original.external?.purchaseId) return { url: `${base}/checkout/p/${original.external.purchaseId}/spc?referrer=recart` };
      return { url: `${base}/checkout/entry/cart?ref_=recart` };
    }

    // Local demo store: open a fresh purchase for the same cart with the offered points pre-applied.
    const pricing = original.items.length ? priceCart(original.items.map((l) => ({ asin: l.asin, quantity: l.quantity }))) : original.pricing;
    const fresh = this.detector.view({ customerId: original.customerId, source: "recart-link", pricing, items: original.items });
    fresh.recoveredFromPurchaseId = original.id;
    fresh.recoveredBy = contact.id;
    const program = contact.offer?.program || "";
    return { url: `/store/spc.html?purchase=${encodeURIComponent(fresh.id)}&apply=${encodeURIComponent(program)}&recart=${encodeURIComponent(contact.id)}` };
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
    // Attribution: a purchase opened from a ReCart link carries recoveredBy. For real Checkout pages
    // (extension) the link starts a fresh purchase we can't see, so use last click: the same customer
    // clicked a ReCart link within the link lifetime.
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
