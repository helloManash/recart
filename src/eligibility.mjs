// Who we may contact, when, and on which channel. These are hard rules, not model output:
// the model never decides whether a customer can be contacted.

import { bestPointsOffer } from "./points.mjs";

export const SKIP_REASONS = Object.freeze({
  noConsent: "no_marketing_consent",
  noPoints: "no_usable_points",
  tooSmall: "savings_below_threshold",
  frequencyCap: "frequency_cap",
  quietHours: "quiet_hours",
  noChannel: "no_permitted_channel",
  alreadyPlaced: "order_already_placed",
});

export function localHour(timeZone, at) {
  const hour = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(new Date(at));
  return Number(hour) % 24;
}

export function inQuietHours(hour, start, end) {
  // e.g. start 21, end 9 -> quiet from 21:00 to 08:59
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

function permittedChannels(customer) {
  const permitted = [];
  if (customer.consent.alexaNotifications && customer.hasAlexaDevice) permitted.push("alexa");
  if (customer.consent.voiceCalls) permitted.push("voice"); // voice only with explicit opt-in
  if (customer.consent.sms) permitted.push("sms");
  if (customer.consent.email) permitted.push("email");
  return permitted;
}

export function decideContact({ customer, purchase, contactsForCustomer = [], config, now }) {
  if (purchase.status === "placed") return { contact: false, reason: SKIP_REASONS.alreadyPlaced };
  if (!customer.consent?.marketingContact) return { contact: false, reason: SKIP_REASONS.noConsent };

  const totalYen = purchase.pricing?.totalYen ?? 0;
  const offer = bestPointsOffer(customer, totalYen);
  if (!offer) return { contact: false, reason: SKIP_REASONS.noPoints };
  if (offer.usableYen < config.minSavingsYen) return { contact: false, reason: SKIP_REASONS.tooSmall, offer };

  const capMs = config.contactCapPerDays * 24 * 3600 * 1000;
  const recent = contactsForCustomer.find((c) => c.status !== "skipped" && now - c.createdAt < capMs);
  if (recent) return { contact: false, reason: SKIP_REASONS.frequencyCap, offer, lastContactId: recent.id };

  if (!config.ignoreQuietHours) {
    const hour = localHour(customer.timezone, now);
    if (inQuietHours(hour, config.quietHoursStart, config.quietHoursEnd)) {
      return { contact: false, reason: SKIP_REASONS.quietHours, offer, localHour: hour };
    }
  }

  const permitted = permittedChannels(customer);
  if (permitted.length === 0) return { contact: false, reason: SKIP_REASONS.noChannel, offer };
  const channel = permitted.includes(customer.preferredChannel) ? customer.preferredChannel : permitted[0];
  // The link itself always arrives as a message: SMS if allowed, then email, then the Alexa app, otherwise an
  // Amazon app push notification (transactional to the customer's own cart).
  // A reminder sent as a text or an email carries the link itself.
  const linkChannel =
    channel === "sms" || channel === "email"
      ? channel
      : customer.consent.sms ? "sms" : customer.consent.email ? "email" : permitted.includes("alexa") ? "alexa" : "push";
  return { contact: true, channel, linkChannel, permitted, offer };
}
