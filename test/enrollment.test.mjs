// Points accounts page: enroll / un-enroll / default, the optional promotional opt-ins on the enroll step,
// the reminder preview (same rules as a real drop-off), and an enrolled account flowing through checkout.

import { test } from "node:test";
import assert from "node:assert/strict";

import { findCustomer } from "../src/fixtures.mjs";
import { accountsView, enrollAccount, unenrollAccount, setApplyByDefault, previewEnrollment } from "../src/enrollment.mjs";
import { createLocalApi, WEB_CONFIG } from "../web/js/local-api.mjs";

const NOON_TOKYO = Date.parse("2026-12-03T03:00:00Z");
const config = { ...WEB_CONFIG, ignoreQuietHours: false };
const ok = { postcode: "153-0064", acceptTerms: true };

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
const after = (customer, change) => ({ ...customer, ...change });

test("accounts view lists enrolled, eligible and every program", () => {
  const v = accountsView(findCustomer("demo-priya"));
  assert.deepEqual(v.enrolled.map((a) => a.program), ["DocomoPoints"]);
  assert.deepEqual(v.eligible.map((a) => [a.program, a.cardTail]), [["RecruitPoints", "3058"]]);
  assert.deepEqual(Object.fromEntries(v.programs.map((p) => [p.program, p.status])), { VPoints: "not_eligible", RecruitPoints: "eligible", DocomoPoints: "enrolled" });
});

test("enroll validates the form and only enrolls eligible accounts", () => {
  const priya = findCustomer("demo-priya");
  assert.throws(() => enrollAccount(priya, { ...ok, program: "VPoints" }), /isn't eligible/);
  assert.throws(() => enrollAccount(priya, { ...ok, program: "RecruitPoints", postcode: "12" }), /billing postcode/);
  assert.throws(() => enrollAccount(priya, { ...ok, program: "RecruitPoints", acceptTerms: false }), /Accept the terms/);
  const c = after(priya, enrollAccount(priya, { ...ok, program: "RecruitPoints", applyByDefault: true }));
  assert.deepEqual(c.points.map((p) => [p.program, p.applyByDefault]), [["DocomoPoints", false], ["RecruitPoints", true]]);
  assert.deepEqual(accountsView(c).eligible, []);
  assert.throws(() => enrollAccount(c, { ...ok, program: "RecruitPoints" }), /isn't eligible|already enrolled/);
});

test("opt-ins only add consent; unticked boxes never remove it", () => {
  const kenji = findCustomer("demo-kenji"); // no consent at all
  assert.equal(enrollAccount(kenji, { ...ok, program: "DocomoPoints" }).consent, kenji.consent);
  const c = enrollAccount(kenji, { ...ok, program: "DocomoPoints", optIns: { email: true } }).consent;
  assert.deepEqual(c, { ...kenji.consent, marketingContact: true, email: true });
  const priya = findCustomer("demo-priya");
  assert.deepEqual(enrollAccount(priya, { ...ok, program: "RecruitPoints", optIns: { sms: false } }).consent, priya.consent);
});

test("un-enroll puts the account back to eligible; one default at a time", () => {
  const taro = findCustomer("demo-taro");
  const u = after(taro, unenrollAccount(taro, "DocomoPoints"));
  assert.deepEqual(u.points.map((p) => p.program), ["RecruitPoints"]);
  assert.ok(accountsView(u).eligible.some((e) => e.program === "DocomoPoints"));
  const d1 = after(taro, setApplyByDefault(taro, "RecruitPoints", true));
  const d2 = after(d1, setApplyByDefault(d1, "DocomoPoints", true));
  assert.deepEqual(d2.points.map((p) => p.applyByDefault), [false, true]);
});

test("preview explains the real decision for the shopper after enrolling", () => {
  const kenji = findCustomer("demo-kenji");
  const p = (optIns, customer = kenji, now = NOON_TOKYO) => previewEnrollment(after(customer, enrollAccount(customer, { ...ok, program: "DocomoPoints", optIns })), { config, now });
  assert.equal(p({}).summary, "You won't get reminders because promotional contact is off.");
  assert.equal(p({ email: true }).summary, "We'd remind you by email, with the link in the same message.");
  assert.equal(p({ voiceCalls: true, email: true }).summary, "We'd remind you by a phone call, with the link by email.");
  assert.ok(p({ alexaNotifications: true }).notes.some((n) => /need an Alexa device/.test(n)));
  assert.equal(p({ email: true }, kenji, Date.parse("2026-12-03T14:00:00Z")).reason, "quiet_hours");
  const priya = findCustomer("demo-priya"); // already allows calls + SMS
  const h = previewEnrollment(after(priya, enrollAccount(priya, { ...ok, program: "RecruitPoints" })), { config, now: NOON_TOKYO });
  assert.equal(h.summary, "We'd remind you by a phone call, with the link by text message (SMS).");
});

test("static flow: enroll with an email opt-in, checkout applies the default, drop-off sends a reminder", async () => {
  const storage = memoryStorage();
  const api = createLocalApi({ storage, now: () => NOON_TOKYO });
  const flushed = [];
  const tab = createLocalApi({ storage, now: () => NOON_TOKYO, onFlush: (e) => flushed.push(...e) });

  const { preview: pre } = await tab.call("/api/accounts/enroll/preview", { customerId: "demo-kenji", program: "DocomoPoints", optIns: { email: true } });
  assert.equal(pre.willContact, true);
  await assert.rejects(tab.call("/api/accounts/enroll", { customerId: "demo-kenji", program: "DocomoPoints", postcode: "1" }), /billing postcode/);
  const { accounts, preview } = await tab.call("/api/accounts/enroll", { customerId: "demo-kenji", program: "DocomoPoints", ...ok, applyByDefault: true, optIns: { email: true } });
  assert.equal(preview.summary, "We'd remind you by email, with the link in the same message.");
  assert.ok(accounts.enrolled.some((a) => a.program === "DocomoPoints" && a.applyByDefault));
  assert.ok(flushed.some((e) => e.type === "account.enrolled"));

  // Another tab sees the change, and the drop-off flow uses it.
  const { customers } = await api.call("/api/customers");
  assert.equal(customers.find((c) => c.id === "demo-kenji").consent.email, true);
  const { purchaseId } = await api.call("/api/cart/checkout", { customerId: "demo-kenji", items: [{ asin: "B0DEMO0002", quantity: 1 }] });
  assert.ok((await api.call(`/api/purchases/${purchaseId}`)).customer.points.find((p) => p.program === "DocomoPoints").applyByDefault);
  await api.call("/api/demo/abandon-now", { purchaseId });
  const { contacts } = await api.call("/api/contacts?customerId=demo-kenji");
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].plannedChannel, "email");

  // Reset puts the demo shoppers back as they were.
  await api.call("/api/demo/reset", {});
  assert.equal((await api.call("/api/customers")).customers.find((c) => c.id === "demo-kenji").consent.marketingContact, false);
});
