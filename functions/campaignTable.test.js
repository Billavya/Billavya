// The Campaign table, filled from real orders placed through the real endpoints.
const test = require("node:test");
const assert = require("node:assert/strict");
const { col, hooks, stripe, call } = require("./testing/fakeFirebase");
const fns = require("./index");
const { TABLE } = require("./campaignTable");

const DAY = 86400000, now = Date.now();
const day = (n) => new Date(now + n * DAY).toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
col("merchants").set("a", { email: "a@x.com", businessName: "My Store", category: "Groceries", country: "Canada", city: "Toronto", apiKey: "key-a" });
col("merchants").set("c", { email: "c@x.com", businessName: "Sub Store", category: "Groceries", country: "Canada", city: "Whitby", apiKey: "key-c" });
for (const m of ["My Store", "Sub Store"]) for (const [who, ago] of [["GONE-1", 60], ["GONE-2", 90], ["REGULAR", 3]])
  col("invoices").set(m + who, { avyayaId: who, createdAtMs: now - ago * DAY, total: 50, items: [], merchant: m, country: "Canada", folder: "Groceries" });
const order = (submissionId) => ({
  returnUrl: "https://ginapp.ca/",
  campaign: { pricingModel: "merchant_portal_tiered", termsVersion: "2026-12-23", submissionReference: "REF-1", submissionId, plan: { mode: "cart", tierKey: "custom", lines: [
    { name: "Win back", code: "AVY-MYS-DEC-52-01-01", validUntil: day(7), weeks: 1, tier: { key: "custom", label: "R", offerText: "Come back soon.", minBill: 30 }, criteria: [{ code: "LAP", value: "30 days", label: "Lapsed", discountPct: 15, capAmount: 10 }] },
    { name: "Regulars", code: "AVY-MYS-DEC-52-01-02", validUntil: day(14), weeks: 2, tier: { key: "custom", label: "R", offerText: "Thank you.", minBill: 0 }, criteria: [{ code: "REC", value: "1 month", label: "Recent", discountPct: 5, capAmount: 5 }] },
  ] } },
});
const A = { apiKey: "key-a" }, C = { apiKey: "key-c" };
const last = () => [...stripe.sessions.values()].at(-1);
const webhook = (s) => call(fns.stripeWebhook, null, { rawBody: JSON.stringify({ type: "checkout.session.completed", data: { object: { ...s } } }) });
const created = (fn, c, id, data) => fn({ params: { id }, data: { data: () => data || col(c).get(id) } });
const rows = () => [...col(TABLE)].map(([id, r]) => ({ id, ...r }));
const clear = () => ["Campaign table", "campaigns", "offers", "subscriptions", "pendingCampaignCheckouts"].forEach((c) => col(c).clear());

test("pay per use: one row per campaign, from checkout to sent", async () => {
  clear();
  assert.equal((await call(fns.createCampaignCheckout, order(), A)).status, 200);
  const s = last(), id = s.metadata.pendingCampaignId, pending = col("pendingCampaignCheckouts").get(id);
  await created(fns.campaignTableCheckout, "pendingCampaignCheckouts", id);
  assert.deepEqual(rows().map((r) => [r.id, r.method, r.status, r.campaign, r.price, r.orderTotal, r.offersSent]),
    [[id + "-1", "Pay per use", "Waiting for payment", "Win back", 10, 30, null], [id + "-2", "Pay per use", "Waiting for payment", "Regulars", 20, 30, null]]);

  s.payment_status = "paid";
  await webhook(s);
  await fns.campaignTableCampaign({ params: { id: s.id } });
  // A late or repeated event changes nothing.
  await created(fns.campaignTableCheckout, "pendingCampaignCheckouts", id, pending);
  await fns.campaignTableCampaign({ params: { id: s.id } });
  assert.equal(rows().length, 2);
  const { createdAt, sentAt, ...first } = rows()[0];
  assert.ok(createdAt instanceof Date && sentAt instanceof Date);
  assert.deepEqual(first, {
    id: id + "-1", type: "Campaign", method: "Pay per use", orderId: s.id, reference: "REF-1", merchantEmail: "a@x.com", businessName: "My Store", category: "Groceries",
    country: "Canada", city: "Toronto", currency: "CAD", termsVersion: "2026-12-23", status: "Sent", orderTotal: 30, campaignNumber: 1, campaignsInOrder: 2,
    campaign: "Win back", parameters: first.parameters, message: "Come back soon.", code: "AVY-MYS-DEC-52-01-01", discountPct: 15, maxOff: 10, minimumBill: 30,
    weeks: 1, startsOn: null, runsUntil: day(7), price: 10, offersSent: 2, subscriptionId: null,
  });
  assert.match(first.parameters, /: 30 days$/);
  assert.equal(/GONE|REGULAR|undefined/.test(JSON.stringify(rows())), false); // never which shoppers
});

test("a failed send shows as failed, then sent", async () => {
  clear();
  await call(fns.createCampaignCheckout, order(), A);
  const s = last(); s.payment_status = "paid";
  hooks.beforeCreate = (c) => { if (c === "offers") throw new Error("network"); };
  await webhook(s);
  hooks.beforeCreate = null;
  await fns.campaignTableCampaign({ params: { id: s.id } });
  assert.match(rows()[0].status, /^Failed/);
  await webhook(s);
  await fns.campaignTableCampaign({ params: { id: s.id } });
  assert.deepEqual(rows().map((r) => r.status), ["Sent", "Sent"]);
});

test("subscription: a row for the payment and for every campaign launched with it", async () => {
  clear();
  const cart = order().campaign.plan.lines.map(({ code, ...l }) => l);
  assert.equal((await call(fns.createSubscriptionCheckout, { periods: 1, termsVersion: "2026-12-24", returnUrl: "https://ginapp.ca/", cart }, C)).status, 200);
  const s = last(); s.payment_status = "paid";
  Object.assign(s, { amount_total: 40000 }); s.metadata.periods = "2"; // as sold before each payment was 30 days
  await webhook(s);
  await created(fns.campaignTableSubscription, "subscriptions", s.id);
  const l = await call(fns.launchSubscribedCampaign, order("form1"), C);
  assert.equal(l.status, 200, JSON.stringify(l.body));
  await fns.campaignTableCampaign({ params: { id: l.body.sessionId } });
  const [sub, ...campaigns] = rows();
  assert.deepEqual([sub.type, sub.method, sub.status, sub.price, sub.campaign, sub.chosenWhenBought, sub.runsUntil], ["Subscription", "Subscription", "Paid", 400, "Unlimited campaigns, 60 days", "Win back; Regulars", day(60)]);
  assert.deepEqual(campaigns.map((r) => [r.type, r.method, r.status, r.campaign, r.price, r.offersSent, r.merchantEmail]),
    [["Campaign", "Subscription", "Sent", "Win back", 0, 2, "c@x.com"], ["Campaign", "Subscription", "Sent", "Regulars", 0, 1, "c@x.com"]]);
  assert.equal(JSON.stringify(rows()).includes("undefined"), false);
});

test("orders from the older pages, and everything placed before the table existed", async () => {
  clear();
  await call(fns.createCampaignCheckout, { returnUrl: "x", campaign: { category: "Groceries", country: "Canada", tier: "Basic", criteria: [{ label: "Lapsed" }, "Weekend"] } }, A);
  const s = last(); s.payment_status = "paid";
  await webhook(s);
  await call(fns.createCampaignCheckout, order(), A); // never paid
  col("campaigns").set("cs_old", { merchantEmail: "a@x.com", country: "Canada", status: "sent", amountPaidSmallestUnit: 2000, createdAtMs: now, stripeSessionId: "cs_old", results: { totalCustomers: 3, lines: [{ name: "Old one", code: "X", sent: 3, discountPct: 10, capAmount: 5 }] } });
  const table = require("./campaignTable")(require("firebase-admin").firestore());
  assert.deepEqual(await table.fillFromOrders(), { campaigns: 2, subscriptions: 0, checkouts: 1 });
  await table.fillFromOrders();
  assert.deepEqual(rows().map((r) => [r.campaign, r.status, r.parameters, r.offersSent]), [
    ["Basic", "Received, set up by hand", "Lapsed; Weekend", null], ["Old one", "Sent", null, 3],
    ["Win back", "Waiting for payment", rows()[2].parameters, null], ["Regulars", "Waiting for payment", rows()[3].parameters, null]]);
  for (const r of rows()) for (const [k, v] of Object.entries(r)) assert.notEqual(v, undefined, k); // Firestore refuses undefined
});
