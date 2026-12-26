// A campaign from checkout to delivered offers, through the real endpoints.
const test = require("node:test");
const assert = require("node:assert/strict");
const { col, hooks, stripe, call } = require("./testing/fakeFirebase");
const fns = require("./index");

const DAY = 86400000, now = Date.now();
// The shop's own calendar date, as the page sends it.
const day = (n) => new Date(now + n * DAY).toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
col("merchants").set("a", { email: "a@x.com", businessName: "My Store", category: "Groceries", country: "Canada", city: "Toronto", address: "1 St, Toronto", apiKey: "key-a" });
col("merchants").set("b", { email: "b@x.com", businessName: "Other", category: "Groceries", country: "Canada", apiKey: "key-b" });
const receipt = (avyayaId, daysAgo, more) => col("invoices").set(`${avyayaId}-${daysAgo}`, { avyayaId, createdAtMs: now - daysAgo * DAY, total: 50, items: [], merchant: "My Store", country: "Canada", folder: "Groceries", ...more });
receipt("GONE-1", 60); receipt("GONE-2", 90); receipt("REGULAR", 3); receipt("ELSEWHERE", 60, { merchant: "Other" }); receipt("INDIA", 60, { country: "India" });

const order = (more = {}) => ({
  returnUrl: "https://ginapp.ca/merchant-portal/",
  campaign: {
    merchantEmail: "b@x.com", businessName: "Someone Else", category: "Food", country: "India",
    pricingModel: "merchant_portal_tiered", pricing: { mode: "dense", tierKey: "custom", isPerCriterion: true, weeks: 1, selectedCount: 0.01 },
    criteria: [], status: "paid", termsVersion: "2026-12-23", submissionReference: "REF-1",
    plan: { mode: "cart", tierKey: "custom", lines: [
      { name: "Win back", code: "AVY-MYS-DEC-52-01-01", validUntil: day(7), weeks: 1, tier: { key: "custom", label: "R", offerText: "Come back soon.", minBill: 30 }, criteria: [{ code: "LAP", value: "30 days", label: "Lapsed", discountPct: 15, capAmount: 10 }] },
      { name: "Regulars", code: "AVY-MYS-DEC-52-01-02", validUntil: day(14), weeks: 2, tier: { key: "custom", label: "R", offerText: "Thank you.", minBill: 0 }, criteria: [{ code: "REC", value: "1 month", label: "Recent", discountPct: 5, capAmount: 5 }] },
    ] },
    ...more,
  },
});
const A = { apiKey: "key-a" };
const offers = () => [...col("offers").values()];
async function checkout() {
  const r = await call(fns.createCampaignCheckout, order(), A);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return [...stripe.sessions.values()].at(-1);
}
const webhook = (s) => call(fns.stripeWebhook, null, { rawBody: JSON.stringify({ type: "checkout.session.completed", data: { object: { ...s } } }) });

test("checkout needs the merchant's key, and uses their own details and price", async () => {
  assert.equal((await call(fns.createCampaignCheckout, order())).status, 401);
  const s = await checkout();
  assert.equal(s.amount_total, 3000); // $10 x (1 parameter x 1 week + 1 x 2 weeks)
  assert.equal(s.currency, "cad");
  const pending = col("pendingCampaignCheckouts").get(s.metadata.pendingCampaignId);
  assert.equal(pending.campaign.merchantEmail, "a@x.com");
  assert.equal(pending.campaign.businessName, "My Store");
  assert.equal(pending.campaign.terms.version, "2026-12-23");
  const noTerms = await call(fns.createCampaignCheckout, order({ termsVersion: undefined, terms: { version: "2026-12-23" } }), A);
  assert.equal(noTerms.status, 422);
  assert.match(noTerms.body.error, /agree/);
  const bad = await call(fns.createCampaignCheckout, order({ plan: null }), A);
  assert.equal(bad.status, 422);
});

test("nothing is sent until it's paid", async () => {
  const s = await checkout();
  assert.equal((await call(fns.campaignResult, { sessionId: s.id }, A)).status, 404);
  assert.equal((await webhook(s)).status, 200);
  assert.equal(offers().length, 0);
});

test("the server sends the offers even if the merchant never comes back", async () => {
  const s = await checkout(); s.payment_status = "paid";
  assert.equal((await webhook(s)).status, 200);
  const sent = offers().map((o) => [o.avyayaId, o.pct, o.code]).sort();
  assert.deepEqual(sent, [["GONE-1", "15% OFF", "AVY-MYS-DEC-52-01-01"], ["GONE-2", "15% OFF", "AVY-MYS-DEC-52-01-01"], ["REGULAR", "5% OFF", "AVY-MYS-DEC-52-01-02"]]);
  assert.equal(offers()[0].minSpend, 30);
  assert.match(offers()[0].desc, /^Come back soon\. Up to \$10 off\. On bills over \$30\. Valid until /);

  const r = await call(fns.campaignResult, { sessionId: s.id }, A);
  assert.deepEqual(r.body.results.lines.map((l) => l.sent), [2, 1]);
  assert.equal(r.body.results.totalCustomers, 4);
  assert.equal(/GONE|REGULAR|ELSEWHERE|avyayaId/.test(JSON.stringify([r.body, ...col("campaigns").values()])), false);

  const sum = r.body.summary;
  assert.deepEqual([sum.reference, sum.amount, sum.currency, sum.businessName, sum.termsVersion], ["REF-1", 30, "CAD", "My Store", "2026-12-23"]);
  assert.deepEqual(sum.lines.map((l) => [l.price, l.sent, l.weeks, l.minBill]), [[10, 2, 1, 30], [20, 1, 2, 0]]);
  assert.deepEqual(sum.lines[0].criteria, [{ code: "LAP", label: "Lapsed", value: "30 days" }]);
  const pdf = await call(fns.downloadCampaignSummary, { sessionId: s.id }, A);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.body.subarray(0, 4).toString(), "%PDF");

  for (const fn of [fns.campaignResult, fns.downloadCampaignSummary]) {
    assert.equal((await call(fn, { sessionId: s.id }, { apiKey: "key-b" })).status, 404);
    assert.equal((await call(fn, { sessionId: s.id })).status, 401);
  }
  assert.equal((await call(fns.campaignResult, { sessionId: "cs_test_madeup000000" }, A)).status, 404);
  await webhook(s); // Stripe may call twice
  assert.equal(offers().length, 3);
  assert.equal((await call(fns.nextCampaignNumber, null, { ...A, method: "GET" })).body.number, 2);
});

test("webhook and returning merchant at the same moment send once", async () => {
  col("offers").clear();
  const s = await checkout(); s.payment_status = "paid";
  const [w, r] = await Promise.all([webhook(s), call(fns.campaignResult, { sessionId: s.id }, A)]);
  assert.equal(w.status, 200);
  assert.ok([200, 202].includes(r.status));
  assert.equal(offers().length, 3);
});

test("another merchant can't trigger or see an order that isn't recorded yet", async () => {
  const s = await checkout(); s.payment_status = "paid";
  col("offers").clear();
  assert.equal((await call(fns.campaignResult, { sessionId: s.id }, { apiKey: "key-b" })).status, 404);
  assert.equal(offers().length, 0);
});

test("a crash halfway is retried without sending anyone twice or undoing a used offer", async () => {
  col("offers").clear();
  const s = await checkout(); s.payment_status = "paid";
  let n = 0;
  hooks.beforeCreate = (c) => { if (c === "offers" && ++n % 2 === 0) throw new Error("network"); };
  assert.equal((await webhook(s)).status, 500); // asks Stripe to call again
  assert.equal(col("campaigns").get(s.id).status, "failed");
  const waiting = await call(fns.campaignResult, { sessionId: s.id }, A);
  assert.equal(waiting.status, 500);
  assert.equal(waiting.body.summary.amount, 30);
  assert.equal(waiting.body.summary.lines[0].sent, null);
  hooks.beforeCreate = null;
  const [id, first] = [...col("offers")][0];
  col("offers").set(id, { ...first, redeemedAtMs: 1 });
  assert.equal((await webhook(s)).status, 200);
  assert.equal(offers().length, 3);
  assert.equal(col("offers").get(id).redeemedAtMs, 1);
  assert.equal(col("campaigns").get(s.id).status, "sent");
});

test("the older campaign pages still record an order for us to set up", async () => {
  col("offers").clear();
  const r = await call(fns.createCampaignCheckout, { returnUrl: "x", campaign: { category: "Groceries", tier: "basic", criteria: [{ label: "a" }, { label: "b" }] } }, A);
  assert.equal(r.status, 200);
  const s = [...stripe.sessions.values()].at(-1); s.payment_status = "paid";
  assert.equal(s.amount_total, 4000);
  await webhook(s);
  assert.equal(col("campaigns").get(s.id).status, "submitted");
  assert.equal(offers().length, 0);
});

test("a subscription: paid once, counted once, then campaigns launch free and end with it", async () => {
  col("offers").clear();
  const C = { apiKey: "key-c" };
  col("merchants").set("c", { email: "c@x.com", businessName: "My Store", category: "Groceries", country: "Canada", city: "Toronto", address: "1 St, Toronto", apiKey: "key-c" });
  const status = async () => (await call(fns.subscriptionStatus, null, { ...C, method: "GET" })).body;
  let form = 0;
  const launch = (more) => { const o = order({ merchantEmail: undefined, ...more }); o.campaign = { submissionId: "form" + ++form, ...o.campaign }; return call(fns.launchSubscribedCampaign, o, C); };
  const buy = (more) => call(fns.createSubscriptionCheckout, { periods: 1, termsVersion: "2026-12-24", returnUrl: "https://ginapp.ca/", ...more }, C);

  assert.deepEqual([(await status()).active, (await status()).price], [false, 200]);
  assert.equal((await launch()).status, 422);
  for (const bad of [{ periods: 0 }, { periods: 13 }, { periods: 1.5 }, { periods: "1" }, { termsVersion: "" }]) assert.equal((await buy(bad)).status, 422, JSON.stringify(bad));
  assert.equal((await buy({ periods: 3 })).status, 200);
  assert.equal([...stripe.sessions.values()].at(-1).amount_total, 60000);
  // The cart they had is kept with the order. One that can't be read doesn't stop the purchase.
  assert.equal((await buy({ cart: [{ name: "Broken" }, null] })).status, 200);
  assert.equal([...stripe.sessions.values()].at(-1).metadata.cartId, "");
  const cart = order().campaign.plan.lines.map(({ code, ...l }) => l);
  cart.push({ ...cart[0], name: "Still waiting" });
  await buy({ cart });
  const s = [...stripe.sessions.values()].at(-1);
  assert.equal(s.amount_total, 20000);

  // Nothing before it's paid, and nobody else can use it.
  assert.equal((await call(fns.campaignResult, { sessionId: s.id }, C)).status, 404);
  assert.equal((await status()).active, false);
  s.payment_status = "paid";
  assert.equal((await call(fns.campaignResult, { sessionId: s.id }, { apiKey: "key-b" })).status, 404);
  const [w, r] = await Promise.all([webhook(s), call(fns.campaignResult, { sessionId: s.id }, C)]);
  await webhook(s);
  assert.equal(w.status, 200);
  assert.deepEqual([r.body.summary.amount, r.body.summary.subscription.days, r.body.summary.subscription.endsOn], [200, 30, day(30)]);
  assert.deepEqual(r.body.summary.lines.map((x) => [x.name, x.waiting, x.weeks, x.validUntil, x.message]),
    [["Win back", true, 1, undefined, "Come back soon."], ["Regulars", true, 2, undefined, "Thank you."], ["Still waiting", true, 1, undefined, "Come back soon."]]);
  assert.equal(col("subscriptionCarts").size, 0);
  assert.deepEqual([(await status()).active, (await status()).endsOn, (await status()).ends[0]], [true, day(30), day(60)]);
  assert.equal((await call(fns.downloadCampaignSummary, { sessionId: s.id }, C)).body.subarray(0, 4).toString(), "%PDF");
  assert.equal((await call(fns.downloadCampaignSummary, { sessionId: s.id }, { apiKey: "key-b" })).status, 404);

  // Paying for a campaign that's already covered is refused.
  assert.match((await call(fns.createCampaignCheckout, order(), C)).body.error, /already covers/);

  // Ten days left: the 14-day campaign is cut short, the 7-day one isn't.
  const key = encodeURIComponent("c@x.com"), end = Date.parse(day(10) + "T23:59:59-05:00");
  const sub = col("merchantSubscriptions").get(key);
  col("merchantSubscriptions").set(key, { ...sub, endsOn: day(10), endsAtMs: end });
  const l = await launch({ viaSubscription: false });
  assert.equal(l.status, 200, JSON.stringify(l.body));
  assert.equal(offers().length, 3);
  assert.equal(Math.max(...offers().map((o) => o.expiresAtMs)), offers().find((o) => o.avyayaId === "REGULAR").expiresAtMs);
  assert.ok(offers().every((o) => o.expiresAtMs <= end + 3600000)); // an hour's slack for a clock change
  const res = await call(fns.campaignResult, { sessionId: l.body.sessionId }, C);
  assert.deepEqual(res.body.summary.lines.map((x) => [x.validUntil, !!x.endsWithSubscription, x.price, x.sent]), [[day(7), false, null, 2], [day(10), true, null, 1]]);
  assert.equal(res.body.summary.viaSubscription, true);
  assert.equal((await call(fns.campaignResult, { sessionId: l.body.sessionId }, { apiKey: "key-b" })).status, 404);
  assert.equal((await call(fns.campaignResult, { sessionId: "gs_" + "0".repeat(32) }, C)).status, 404);
  assert.equal((await call(fns.downloadCampaignSummary, { sessionId: l.body.sessionId }, C)).status, 200);

  // The order now lists what was launched, and only what's still waiting from the cart.
  const full = await call(fns.campaignResult, { sessionId: s.id }, C);
  assert.deepEqual(full.body.summary.lines.map((x) => [x.name, x.sent, !!x.waiting]), [["Win back", 2, false], ["Regulars", 1, false], ["Still waiting", null, true]]);
  assert.equal((await call(fns.downloadCampaignSummary, { sessionId: "current" }, C)).body.subarray(0, 4).toString(), "%PDF");
  assert.equal((await call(fns.downloadCampaignSummary, { sessionId: "current" }, { apiKey: "key-b" })).status, 404);
  // The page is told what's been used this cycle, so it can remind them.
  assert.deepEqual((await status()).used.map((u) => [u.name, u.criteria.map((c) => [c.code, c.value]), u.launchedAtMs > 0]), [["Win back", [["LAP", "30 days"]], true], ["Regulars", [["REC", "1 month"]], true]]);
  assert.deepEqual((await call(fns.subscriptionStatus, null, { apiKey: "key-b", method: "GET" })).body.used, []);
  // A campaign from before this subscription doesn't count.
  const old = col("campaigns").get(l.body.sessionId);
  col("campaigns").set("gs_old", { ...old, lines: old.lines.map(({ subscriptionId, ...x }) => x), createdAtMs: now - 40 * DAY });
  assert.equal((await status()).used.length, 2);
  col("campaigns").delete("gs_old");

  // Any number of campaigns, and one that fails partway is finished on the next look.
  hooks.beforeCreate = (c) => { if (c === "offers") throw new Error("network"); };
  const f = await launch();
  hooks.beforeCreate = null;
  assert.equal(col("campaigns").get(f.body.sessionId).status, "failed");
  assert.equal((await call(fns.campaignResult, { sessionId: f.body.sessionId }, C)).body.status, "sent");
  assert.equal(offers().length, 6);

  // Pressing Launch again after a lost connection is the same order, not a second one.
  const first = await launch({ submissionId: "same" }), again = await launch({ submissionId: "same" });
  assert.equal(first.body.sessionId, again.body.sessionId);
  assert.equal(offers().length, 9);
  assert.ok(!col("pendingCampaignCheckouts").has(first.body.sessionId));
  assert.equal((await launch({ submissionId: "" })).status, 422);

  // Once it's over, they pay per campaign again.
  col("merchantSubscriptions").set(key, { ...sub, endsAtMs: now - 1 });
  assert.match((await launch()).body.error, /ended/);
  assert.deepEqual((await status()).used, []);
  assert.equal((await call(fns.createCampaignCheckout, order(), C)).status, 200);
});

test("subscriptions are only sold where there's a price", async () => {
  col("merchants").set("d", { email: "d@x.com", businessName: "D", category: "Groceries", country: "India", apiKey: "key-d" });
  assert.equal((await call(fns.subscriptionStatus, null, { apiKey: "key-d", method: "GET" })).body.price, null);
  assert.equal((await call(fns.createSubscriptionCheckout, { periods: 1, termsVersion: "2026-12-24", returnUrl: "x" }, { apiKey: "key-d" })).status, 422);
});
