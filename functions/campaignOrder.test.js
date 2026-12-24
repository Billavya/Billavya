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
  assert.deepEqual(sum.lines[0].criteria, [{ label: "Lapsed", value: "30 days" }]);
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
