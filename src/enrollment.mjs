// Points accounts page: enrolled accounts, eligible accounts, enroll / un-enroll, apply-by-default, and the
// optional promotional contact opt-ins on the enroll step. Pure functions: each takes a customer and returns
// the changed fields; the caller stores them. Whether ReCart would contact the shopper is decided by the real
// rules in eligibility.mjs. Synthetic data only.

import { PROGRAMS } from "./fixtures.mjs";
import { decideContact } from "./eligibility.mjs";

export const OPT_INS = Object.freeze(["email", "sms", "voiceCalls", "alexaNotifications"]);
// The preview prices a typical order so the shopper sees what their points would cover.
export const PREVIEW_CART_YEN = 3000;

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

const programInfo = (id) => ({ program: id, programName: PROGRAMS[id].name, color: PROGRAMS[id].color });

// What the page shows: enrolled accounts, eligible (not yet enrolled) accounts, and every program in the region.
export function accountsView(customer) {
  const enrolled = customer.points.map((p) => ({ ...programInfo(p.program), balance: p.balance, cardTail: p.cardTail || null, applyByDefault: Boolean(p.applyByDefault) }));
  const enrolledIds = new Set(enrolled.map((p) => p.program));
  const eligible = (customer.eligible || []).filter((e) => !enrolledIds.has(e.program)).map((e) => ({ ...programInfo(e.program), cardTail: e.cardTail }));
  const eligibleIds = new Set(eligible.map((e) => e.program));
  const programs = Object.keys(PROGRAMS).map((id) => ({ ...programInfo(id), status: enrolledIds.has(id) ? "enrolled" : eligibleIds.has(id) ? "eligible" : "not_eligible" }));
  return { enrolled, eligible, programs, consent: customer.consent, hasAlexaDevice: customer.hasAlexaDevice };
}

// Opt-ins only add consent: leaving a box unticked never turns off something the shopper already allowed.
function withOptIns(consent, optIns = {}) {
  const chosen = OPT_INS.filter((k) => optIns[k]);
  if (!chosen.length) return consent;
  const next = { ...consent, marketingContact: true };
  for (const k of chosen) next[k] = true;
  return next;
}

export function enrollAccount(customer, { program, postcode, acceptTerms, applyByDefault, optIns } = {}) {
  const eligible = (customer.eligible || []).find((e) => e.program === program);
  if (!eligible) throw fail(400, "This account isn't eligible to enroll");
  if (customer.points.some((p) => p.program === program)) throw fail(409, "This account is already enrolled");
  if (!/^\d{3}-?\d{4}$/.test(String(postcode ?? "").trim())) throw fail(400, "Enter the card's billing postcode (7 digits, e.g. 153-0064)");
  if (!acceptTerms) throw fail(400, "Accept the terms to enroll");
  const others = applyByDefault ? customer.points.map((p) => ({ ...p, applyByDefault: false })) : customer.points;
  const account = { program, balance: eligible.balance, applyByDefault: Boolean(applyByDefault), cardTail: eligible.cardTail };
  return { points: [...others, account], consent: withOptIns(customer.consent, optIns) };
}

// An un-enrolled account goes back to eligible, so the shopper can enroll it again by hand.
export function unenrollAccount(customer, program) {
  const account = customer.points.find((p) => p.program === program);
  if (!account) throw fail(404, "This account isn't enrolled");
  const eligible = (customer.eligible || []).filter((e) => e.program !== program);
  return { points: customer.points.filter((p) => p.program !== program), eligible: [...eligible, { program, balance: account.balance, cardTail: account.cardTail }] };
}

// At most one account applies by default at checkout.
export function setApplyByDefault(customer, program, on) {
  if (!customer.points.some((p) => p.program === program)) throw fail(404, "This account isn't enrolled");
  return { points: customer.points.map((p) => ({ ...p, applyByDefault: p.program === program ? Boolean(on) : on ? false : p.applyByDefault })) };
}

const LABEL = { email: "email", sms: "text message (SMS)", voice: "a phone call", alexa: "Alexa", push: "an app notification" };
const SKIP_TEXT = {
  no_marketing_consent: "You won't get reminders because promotional contact is off.",
  no_usable_points: "You won't get reminders because none of your enrolled accounts has points to use.",
  savings_below_threshold: "You won't get reminders because your points would save less than the minimum.",
  no_permitted_channel: "You won't get reminders because you haven't allowed any channel (email, text, call or Alexa).",
  quiet_hours: "We'd hold the reminder until quiet hours end.",
  frequency_cap: "You won't get another reminder yet: we contact you at most once a week.",
};

export function describeDecision(decision) {
  if (!decision.contact) return SKIP_TEXT[decision.reason] || `You won't get reminders (${decision.reason}).`;
  if (decision.channel === decision.linkChannel) return `We'd remind you by ${LABEL[decision.channel]}, with the link in the same message.`;
  return `We'd remind you by ${LABEL[decision.channel]}, with the link by ${LABEL[decision.linkChannel]}.`;
}

// Runs the same decideContact the drop-off flow uses, for the shopper as they would be after enrolling.
export function previewEnrollment(customer, { config, now }) {
  const purchase = { status: "abandoned", pricing: { totalYen: PREVIEW_CART_YEN } };
  const decision = decideContact({ customer, purchase, contactsForCustomer: [], config, now });
  const notes = [];
  if (customer.consent.alexaNotifications && !customer.hasAlexaDevice) notes.push("Alexa reminders need an Alexa device, so Alexa isn't used.");
  const offer = decision.offer
    ? { program: decision.offer.program, programName: decision.offer.programName, usableYen: decision.offer.usableYen, remainingYen: decision.offer.remainingYen }
    : null;
  return {
    willContact: decision.contact,
    reason: decision.contact ? null : decision.reason,
    channel: decision.channel || null,
    linkChannel: decision.linkChannel || null,
    permitted: decision.permitted || [],
    sampleCartYen: PREVIEW_CART_YEN,
    offer,
    summary: describeDecision(decision),
    notes,
  };
}
