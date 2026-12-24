// Campaigns with a start date and an end date: what is accepted, what it
// costs, and when the offers go out.
const test = require("node:test");
const assert = require("node:assert/strict");
const { col, hooks, stripe, call } = require("./testing/fakeFirebase");
const fns = require("./index");

const DAY = 86400000, real = Date.now, now = real();
let shift = 0;
Date.now = () => real() + shift; // lets a test move to a later day
const day = (n) => new Date(now + n * DAY).toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
for (const [k, more] of [["a", {}], ["c", {}]]) col("merchants").set(k, { email: k + "@x.com", businessName: "Store " + k, category: "Groceries", country: "Canada", city: "Toronto", apiKey: "key-" + k, ...more });
const receipt = (m, who, at) => col("invoices").set(m + who + at, { avyayaId: who, createdAtMs: at, total: 50, items: [], merchant: "Store " + m, country: "Canada", folder: "Groceries" });
for (const m of ["a", "c"]) { receipt(m, "GONE", now - 60 * DAY); receipt(m, "LATER", now - 25 * DAY); }
const line = (name, startsOn, validUntil, more) => ({ name, code: "AVY-MYS-DEC-52-01-0" + name.length, startsOn, validUntil, tier: { key: "custom", label: "R", offerText: "Hi.", minBill: 0 }, criteria: [{ code: "LAP", value: "30 days", label: "Lapsed", discountPct: 10, capAmount: 5 }], ...more });
const order = (lines, submissionId = "s") => ({ returnUrl: "x", campaign: { pricingModel: "merchant_portal_tiered", termsVersion: "2026-12-25", submissionId, plan: { mode: "cart", tierKey: "custom", lines } } });
const A = { apiKey: "key-a" }, C = { apiKey: "key-c" };
const last = () => [...stripe.sessions.values()].at(-1);
const webhook = (s) => call(fns.stripeWebhook, null, { rawBody: JSON.stringify({ type: "checkout.session.completed", data: { object: { ...s } } }) });
const offers = () => [...col("offers").values()];

test("the price comes from the dates, not from the page", async () => {
  for (const [from, to, dollars] of [[0, 7, 10], [0, 0, 10], [0, 8, 20], [3, 17, 20], [0, 28, 40]]) {
    const r = await call(fns.createCampaignCheckout, order([line("One", day(from), day(to), { weeks: 1 })]), A);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(last().amount_total, dollars * 100, `${from} to ${to}`);
  }
});

test("dates that can't work are refused before anyone pays", async () => {
  for (const [from, to, why] of [[day(5), day(4), /on or after/], [day(-3), day(4), /has passed/], [day(120), day(125), /next 90 days/], [day(0), day(30), /4 weeks/], [day(1), null, /start date and an end date/], ["2026-13-45", day(3), /start date and an end date/]]) {
    const r = await call(fns.createCampaignCheckout, order([line("One", from, to)]), A);
    assert.equal(r.status, 422); assert.match(r.body.error, why);
  }
});

test("each campaign goes out on its own start date, once, to the shoppers who fit that day", async () => {
  await call(fns.createCampaignCheckout, order([line("Now", day(0), day(7)), line("Later", day(10), day(17))]), A);
  const s = last(); s.payment_status = "paid";
  await webhook(s);
  assert.deepEqual(offers().map((o) => o.avyayaId), ["GONE"]);
  const get = () => col("campaigns").get(s.id);
  assert.equal(get().status, "scheduled");
  let r = await call(fns.campaignResult, { sessionId: s.id }, A);
  assert.deepEqual([r.status, r.body.status, r.body.summary.lines.map((l) => [l.startsOn, l.sent])], [200, "scheduled", [[day(0), 1], [day(10), null]]]);
  const mine = async () => (await call(fns.merchantOrders, null, { ...A, method: "GET" })).body.campaigns.map((c) => [c.name, c.state, c.startsOn]);
  assert.deepEqual(await mine(), [["Now", "Active", day(0)], ["Later", "Scheduled", day(10)]]);
  await fns.campaignTableCampaign({ params: { id: s.id } });
  assert.deepEqual([...col("Campaign table").values()].map((x) => [x.campaign, x.status, x.startsOn, x.offersSent]), [["Now", "Sent", day(0), 1], ["Later", "Scheduled", day(10), null]]);

  await webhook(s); await fns.sendDueCampaigns(); // too early: nothing more goes out
  assert.equal(offers().length, 1);

  shift = 11 * DAY; // by now LATER hasn't been in for more than 30 days either
  hooks.beforeCreate = (c) => { if (c === "offers") throw new Error("network"); };
  await fns.sendDueCampaigns();
  assert.equal(get().status, "failed");
  assert.deepEqual((await mine()).map((x) => x[1]), ["Ended", "Sending"]);
  hooks.beforeCreate = null;
  await Promise.all([fns.sendDueCampaigns(), fns.sendDueCampaigns()]);
  await fns.sendDueCampaigns();
  assert.deepEqual(offers().map((o) => o.avyayaId).sort(), ["GONE", "GONE", "LATER"]);
  assert.deepEqual([get().status, get().nextAtMs, get().results.lines.map((l) => l.sent)], ["sent", null, [1, 2]]);
  assert.equal(col("pendingCampaignCheckouts").has(s.metadata.pendingCampaignId), false);
  assert.ok(offers().every((o) => o.createdAtMs < o.expiresAtMs));
  shift = 0;
});

test("a subscriber's campaigns stay inside the subscription, however long it is", async () => {
  col("offers").clear();
  const until = (n) => col("merchantSubscriptions").set(encodeURIComponent("c@x.com"), { merchantEmail: "c@x.com", endsOn: day(n), endsAtMs: Date.parse(day(n) + "T23:59:59-05:00"), terms: { version: "x" } });
  until(20);
  const late = await call(fns.launchSubscribedCampaign, order([line("One", day(21), day(25))], "late"), C);
  assert.equal(late.status, 422); assert.match(late.body.error, /subscription ends before/);
  const cut = await call(fns.launchSubscribedCampaign, order([line("One", day(2), day(40))], "cut"), C);
  assert.equal(cut.status, 200, JSON.stringify(cut.body));
  const saved = col("campaigns").get(cut.body.sessionId);
  assert.deepEqual([saved.status, saved.lines[0].validUntil, saved.lines[0].endsWithSubscription], ["scheduled", day(20), true]);
  assert.equal((await call(fns.downloadCampaignSummary, { sessionId: cut.body.sessionId }, C)).body.subarray(0, 4).toString(), "%PDF");
  until(100);
  const long = await call(fns.launchSubscribedCampaign, order([line("One", day(0), day(90))], "long"), C);
  assert.equal(col("campaigns").get(long.body.sessionId).lines[0].validUntil, day(90));
  assert.equal(offers().length, 1);
});
