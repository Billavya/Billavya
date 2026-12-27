// Which payment covers each campaign, and what a refund takes back. Runs the
// real endpoints on a clock the test can move.
const test = require("node:test");
const assert = require("node:assert/strict");
const { col, hooks, stripe, call } = require("./testing/fakeFirebase");
const fns = require("./index");
const { afterRefund, period } = require("./subscription");

const shop = { country: "Canada", city: "Toronto" }, at = (s) => Date.parse(s), pay = 20000;
const buy = (id, periods, before, when) => ({ id, stripeSessionId: id, periods, amountPaidSmallestUnit: periods * pay, ...period(periods, before ? before.endsAtMs : 0, shop, at(when)) });
const D1 = "2026-12-01T10:00:00-05:00", D10 = "2026-12-10T10:00:00-05:00", D11 = "2026-12-11T12:00:00-05:00";
const p1 = buy("p1", 1, null, D1), p2 = buy("p2", 1, p1, D10), p3 = buy("p3", 2, p2, D10), three = [p1, p2, p3];
const ends = (list) => list.map((p) => [p.id, p.endsOn]);

test("a full refund of the running period ends it now; later periods keep their dates", () => {
  const got = afterRefund(three, "p1", pay, shop, at(D11));
  assert.equal(got[0].endsAtMs, at(D11));
  assert.deepEqual(ends(got), [["p1", "2026-12-11"]]); // p2 and p3 untouched
});
test("a full refund of time not started removes it; the period after keeps its dates", () => {
  const got = afterRefund(three, "p2", pay, shop, at(D11));
  assert.equal(got[0].endsAtMs, got[0].startsAtMs);
  assert.deepEqual(ends(got), [["p2", "2026-12-31"]]); // p3 untouched
  assert.deepEqual(ends(afterRefund(three, "p3", 2 * pay, shop, at(D11))), [["p3", "2027-01-30"]]);
});
test("a part refund takes back its share of the days, never days already used", () => {
  assert.deepEqual(ends(afterRefund(three, "p3", pay, shop, at(D11))), [["p3", "2027-03-01"]]);
  const third = afterRefund(three, "p1", 6700, shop, at(D11)); // 10.05 days: 10
  assert.deepEqual([third[0].daysRefunded, ...ends(third).map((x) => x[1])], [10, "2026-12-21"]); // later periods untouched
  assert.equal(afterRefund(three, "p1", 19000, shop, at(D11))[0].endsAtMs, at(D11));
});
test("reported twice counts once; a second refund counts only what's new", () => {
  const once = afterRefund([p1, p2], "p1", 5000, shop, at(D11));
  assert.deepEqual(afterRefund(once, "p1", 5000, shop, at(D11)), []);
  const twice = afterRefund(once, "p1", 10000, shop, at(D11));
  assert.deepEqual(ends(twice), ends(afterRefund([p1, p2], "p1", 10000, shop, at(D11))));
});
test("refunding a period that's over changes no dates", () => {
  const got = afterRefund(three, "p1", pay, shop, at("2027-01-05T10:00:00-05:00"));
  assert.deepEqual(ends(got), [["p1", "2026-12-31"]]);
  assert.equal(got[0].endsAtMs, p1.endsAtMs);
});

test("through the real endpoints", async (t) => {
  let clock = at(D1);
  t.mock.method(Date, "now", () => clock);
  const K = { apiKey: "key-r" };
  col("merchants").set("r", { ...shop, email: "r@x.com", businessName: "R Store", category: "Groceries", address: "1 St, Toronto", apiKey: "key-r" });
  col("invoices").set("i1", { avyayaId: "GONE", createdAtMs: at("2026-10-20T12:00:00-04:00"), total: 50, items: [], merchant: "R Store", country: "Canada", folder: "Groceries" });
  const hook = (type, object) => call(fns.stripeWebhook, null, { rawBody: JSON.stringify({ type, data: { object } }) });
  const purchase = async (periods) => {
    await call(fns.createSubscriptionCheckout, { periods: 1, termsVersion: "2026-12-24", returnUrl: "https://ginapp.ca/" }, K);
    const s = [...stripe.sessions.values()].at(-1);
    s.payment_status = "paid"; s.amount_total = periods * pay; s.metadata.periods = String(periods); // older payments held several
    await hook("checkout.session.completed", s);
    return s;
  };
  const refund = (s, amount) => hook("charge.refunded", { id: "ch_1", payment_intent: s.payment_intent, amount: s.amount_total, amount_refunded: amount });
  const status = async () => (await call(fns.subscriptionStatus, null, { ...K, method: "GET" })).body;
  const history = async () => (await call(fns.merchantOrders, null, { ...K, method: "GET" })).body;
  const summary = async (id) => (await call(fns.campaignResult, { sessionId: id }, K)).body.summary;
  const line = (name, n, startsOn, validUntil) => ({ name, code: "AVY-RST-DEC-50-01-0" + n, startsOn, validUntil, weeks: 2, tier: { key: "custom", label: "R", offerText: "Hi.", minBill: 0 }, criteria: [{ code: "LAP", value: "30 days", label: "Lapsed", short: "Not seen for", discountPct: 10, capAmount: 5 }] });

  const a = await purchase(1);
  clock = at(D10);
  const b = await purchase(1), c = await purchase(2);
  assert.deepEqual((await status()).periods.map((p) => [p.startsOn, p.endsOn, p.state, p.amount]),
    [["2026-12-01", "2026-12-31", "Active", 200], ["2027-01-01", "2027-01-30", "Upcoming", 200], ["2027-01-31", "2027-03-31", "Upcoming", 400]]);

  // One order, three campaigns, each starting under a different payment.
  const r = await call(fns.launchSubscribedCampaign, { campaign: { submissionId: "f1", pricingModel: "merchant_portal_tiered", termsVersion: "2026-12-24", submissionReference: "REF-R", criteria: [],
    pricing: { mode: "dense", tierKey: "custom", isPerCriterion: true, weeks: 1 },
    plan: { mode: "cart", tierKey: "custom", lines: [line("Now", 1, "2026-12-10", "2026-12-24"), line("January", 2, "2027-01-15", "2027-01-29"), line("March", 3, "2027-03-10", "2027-03-24")] } } }, K);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = r.body.sessionId, saved = () => col("campaigns").get(id);
  assert.deepEqual(saved().lines.map((l) => l.subscriptionId), [a.id, b.id, c.id]);
  assert.equal(col("offers").size, 1);
  for (const [s, name] of [[a, "Now"], [b, "January"], [c, "March"]]) assert.deepEqual((await summary(s.id)).lines.map((l) => l.name), [name]);
  assert.deepEqual((await status()).used.map((u) => u.name), ["Now"]);

  // January's payment is refunded: its campaign loses its cover and is cancelled.
  // The payment after it keeps its dates (Jan 31 - Mar 31), so March still goes out.
  assert.equal((await refund(b, pay)).status, 200);
  await refund(b, pay);
  const s1 = await status();
  assert.deepEqual([s1.active, s1.endsOn], [true, "2027-03-31"]);
  assert.deepEqual(s1.periods.map((p) => [p.startsOn, p.endsOn]), [["2026-12-01", "2026-12-31"], ["2027-01-31", "2027-03-31"]]);
  assert.deepEqual([saved().status, saved().lines[2].subscriptionId, saved().results.lines.map((l) => [l.sent, !!l.cancelled])], ["scheduled", c.id, [[1, false], [0, true], [null, false]]]);
  const h = await history();
  assert.deepEqual(h.campaigns.map((x) => [x.name, x.state]).sort(), [["January", "Cancelled"], ["March", "Scheduled"], ["Now", "Active"]]);
  assert.deepEqual(h.payments.map((p) => [p.state, p.refunded]).sort(), [["Active", 0], ["Refunded", 200], ["Upcoming", 0]]);
  assert.equal(col("Campaign table").get(b.id).status, "Refunded");

  // Nothing can be launched into the January gap.
  const gap = await call(fns.launchSubscribedCampaign, { campaign: { submissionId: "f-gap", pricingModel: "merchant_portal_tiered", termsVersion: "2026-12-24", submissionReference: "REF-G", criteria: [],
    pricing: { mode: "dense", tierKey: "custom", isPerCriterion: true, weeks: 1 }, plan: { mode: "cart", tierKey: "custom", lines: [line("Gap", 1, "2027-01-10", "2027-01-20")] } } }, K);
  assert.equal(gap.status, 422);
  assert.match(gap.body.error, /No paid subscription period covers the start of "Gap"/);

  // The rest still goes out on its day.
  clock = at("2027-03-10T00:06:00-05:00");
  await fns.sendDueCampaigns();
  assert.deepEqual([saved().status, saved().results.lines.map((l) => l.sent), saved().lines[2].validUntil], ["sent", [1, 0, 1], "2027-03-24"]);
  assert.equal(col("offers").size, 2);
  const kept = JSON.stringify([...col("offers")]);

  // Everything refunded: it's over at once, launching is refused, and shoppers keep their offers.
  assert.equal((await refund(c, 2 * pay)).status, 200);
  const s2 = await status();
  assert.deepEqual([s2.active, s2.periods], [false, []]);
  assert.equal(JSON.stringify([...col("offers")]), kept);
  assert.equal((await call(fns.launchSubscribedCampaign, { campaign: { submissionId: "f2", termsVersion: "2026-12-24", criteria: [], pricing: {}, plan: { mode: "cart", tierKey: "custom", lines: [line("Late", 1, "2027-03-15", "2027-03-20")] } } }, K)).status, 422);
  assert.equal((await call(fns.campaignResult, { sessionId: c.id }, K)).body.summary.refunded, 400);
  assert.equal((await status()).active, false); // looking at a refunded order doesn't bring it back
  assert.equal((await call(fns.downloadCampaignSummary, { sessionId: c.id }, K)).body.subarray(0, 4).toString(), "%PDF");

  // Buying again starts fresh, that day.
  await purchase(1);
  assert.deepEqual((await status()).periods.map((p) => [p.startsOn, p.endsOn, p.state]), [["2027-03-10", "2027-04-09", "Active"]]);

  // Refunds that aren't for a subscription are left alone.
  assert.equal((await hook("charge.refunded", { id: "ch_x", payment_intent: "pi_other", amount_refunded: 5 })).status, 200);
  assert.equal((await hook("charge.refunded", { id: "ch_y", payment_intent: null, amount_refunded: 5 })).status, 200);
});
