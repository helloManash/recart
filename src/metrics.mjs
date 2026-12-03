// Funnel numbers for the dashboard, split into the live demo and the simulated batch.

import { REASON_CATEGORIES } from "./agent.mjs";

function emptyFunnel() {
  return {
    dropOffs: 0,
    skipped: 0,
    skippedByReason: {},
    contacted: 0,
    byChannel: { voice: 0, alexa: 0, sms: 0, email: 0, push: 0 },
    engaged: 0,
    accepted: 0,
    linksSent: 0,
    clicked: 0,
    recovered: 0,
    optedOut: 0,
    gmsRecoveredYen: 0,
    pointsRedeemedYen: 0,
    reasons: {},
  };
}

export function computeMetrics(state) {
  const live = emptyFunnel();
  const simulated = emptyFunnel();
  const reasonsList = [];

  for (const purchase of state.purchases.values()) {
    if (purchase.abandonedAt) (purchase.simulated ? simulated : live).dropOffs += 1;
  }
  for (const contact of state.contacts.values()) {
    const f = contact.simulated ? simulated : live;
    if (contact.status === "skipped") {
      f.skipped += 1;
      f.skippedByReason[contact.skipReason] = (f.skippedByReason[contact.skipReason] || 0) + 1;
      continue;
    }
    f.contacted += 1;
    if (contact.channel) f.byChannel[contact.channel] = (f.byChannel[contact.channel] || 0) + 1;
    const engaged = contact.transcript.some((t) => t.role === "customer") || Boolean(contact.alexaAction);
    if (engaged) f.engaged += 1;
    if (contact.acceptedAt) f.accepted += 1;
    if (contact.linkToken) f.linksSent += 1;
    const link = contact.linkToken && state.links.get(contact.linkToken);
    if (link?.usedAt) f.clicked += 1;
    if (contact.status === "opted_out") f.optedOut += 1;
    if (contact.reason) {
      f.reasons[contact.reason.category] = (f.reasons[contact.reason.category] || 0) + 1;
      reasonsList.push({ category: contact.reason.category, summary: contact.reason.summary, simulated: Boolean(contact.simulated) });
    }
  }
  for (const order of state.orders.values()) {
    if (!order.recoveredBy) continue;
    const contact = state.contacts.get(order.recoveredBy);
    const f = contact?.simulated ? simulated : live;
    f.recovered += 1;
    f.gmsRecoveredYen += order.totalYen;
    f.pointsRedeemedYen += order.pointsYen;
  }
  return { live, simulated, reasonLabels: REASON_CATEGORIES, reasons: reasonsList };
}
