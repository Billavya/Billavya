// Merchants cancelling a paid period, or a campaign that hasn't started. Runs
// the real endpoints on a clock the test can move.
const test = require("node:test");
const assert = require("node:assert/strict");
const { col, stripe, call } = require("./testing/fakeFirebase");
const fns = require("./index");

const at = (s) => Date.parse(s), pay = 20000;
const DEC1 = "2026-12-01T10:00:00-05:00";
let shops = 0, clock;

/** A new store, with shortcuts for what a merchant does. */
function shop(t) {
  clock = at(DEC1);
  t.mock.method(Date, "now", () => clock);
  const n = ++shops, K = { apiKey: "key-x" + n };
  col("merchants").set("x" + n, { country: "Canada", city: "Toronto", email: `x${n}@x.com`, businessName: "X Store", category: "Groceries", address: "1 St, Toronto", apiKey: K.apiKey });
  col("invoices").set("inv", { avyayaId: "GONE", createdAtMs: at("2026-10-20T12:00:00-04:00"), total: 50, items: [], merchant: "X Store", country: "Canada", folder: "Groceries" });
  const hook = (type, object) => call(fns.stripeWebhook, null, { rawBody: JSON.stringify({ type, data: { object } }) });
  let form = 0;
  return {
    K, hook, go: (when) => { clock = at(when); },
    buy: async () => {
      const r = await call(fns.createSubscriptionCheckout, { periods: 1, termsVersion: "2026-12-26", returnUrl: "https://ginapp.ca/" }, K);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const s = [...stripe.sessions.values()].at(-1);
      s.payment_status = "paid";
      await hook("checkout.session.completed", s);
      return s;
    },
    launch: async (...lines) => {
      const r = await call(fns.launchSubscribedCampaign, { campaign: { submissionId: "f" + ++form, pricingModel: "merchant_portal_tiered", submissionReference: "REF", criteria: [], pricing: { mode: "dense", tierKey: "custom", isPerCriterion: true, weeks: 1 },
        plan: { mode: "cart", tierKey: "custom", lines: lines.map(([name, startsOn, validUntil], i) => ({ name, code: "AVY-RST-DEC-50-01-0" + (i + 1), startsOn, validUntil, weeks: 2, tier: { key: "custom", label: "R", offerText: "Hi.", minBill: 0 }, criteria: [{ code: "LAP", value: "30 days", label: "Lapsed", short: "Not seen for", discountPct: 10, capAmount: 5 }] })) } } }, K);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.sessionId;
    },
    cancel: (s, k = K) => call(fns.cancelSubscription, { paymentId: s.id }, k),
    cancelCampaign: (orderId, line, k = K) => call(fns.cancelCampaign, { orderId, line }, k),
    status: async () => (await call(fns.subscriptionStatus, null, { ...K, method: "GET" })).body,
    history: async () => (await call(fns.merchantOrders, null, { ...K, method: "GET" })).body,
  };
}
const refunds = (s) => stripe.refunds.filter((r) => r.payment_intent === s.payment_intent).length;
const dates = (st) => st.periods.map((p) => [p.startsOn, p.endsOn]);

test("a renewal starts when the subscription ends and lasts 30 days", async (t) => {
  const m = shop(t);
  await m.buy();
  assert.equal((await m.status()).nextStartsOn, "2027-01-01");
  m.go("2026-12-20T10:00:00-05:00");
  await m.buy();
  await m.buy();
  const st = await m.status();
  assert.deepEqual(dates(st), [["2026-12-01", "2026-12-31"], ["2027-01-01", "2027-01-30"], ["2027-01-31", "2027-03-01"]]);
  assert.deepEqual(st.periods.map((p) => p.renewal), [false, true, true]);
});

test("no campaign yet: cancelled at once and refunded in full, once", async (t) => {
  const m = shop(t), s = await m.buy();
  m.go("2026-12-05T10:00:00-05:00");
  assert.equal((await m.status()).periods[0].cantCancel, null);
  assert.equal((await m.cancel(s, shop(t).K)).status, 422); // someone else's
  m.go("2026-12-05T10:00:00-05:00");
  assert.equal(refunds(s), 0);
  assert.deepEqual((await m.cancel(s)).body, { success: true, refund: 200 });
  assert.deepEqual((await m.cancel(s)).body, { success: true, refund: 200 });
  assert.equal(refunds(s), 1);
  const st = await m.status();
  assert.deepEqual([st.active, st.periods], [false, []]);
  // Stripe reporting the same refund changes nothing.
  await m.hook("charge.refunded", { id: "ch", payment_intent: s.payment_intent, amount_refunded: pay });
  assert.deepEqual((await m.history()).payments.map((p) => [p.state, p.refunded]), [["Refunded", 200]]);
  await m.buy();
  assert.deepEqual(dates(await m.status()), [["2026-12-05", "2027-01-04"]]);
});

test("a period with a campaign that has run can't be cancelled, even after it ends", async (t) => {
  const m = shop(t), s = await m.buy();
  await m.launch(["Now", "2026-12-01", "2026-12-08"]);
  for (const day of ["2026-12-02", "2026-12-20"]) {
    m.go(day + "T10:00:00-05:00");
    const r = await m.cancel(s);
    assert.equal(r.status, 422);
    assert.match(r.body.error, /already run a campaign in this period: "Now"/);
  }
  assert.equal(refunds(s), 0);
});

test("a renewal can be cancelled up to one week before it starts", async (t) => {
  const m = shop(t), a = await m.buy(), b = await m.buy(); // b starts Jan 1
  await m.launch(["Now", "2026-12-01", "2026-12-08"]);
  for (const when of ["2026-12-26T00:01:00-05:00", "2027-01-02T10:00:00-05:00"]) {
    m.go(when);
    const r = await m.cancel(b);
    assert.equal(r.status, 422);
    assert.match(r.body.error, /at least one week before it starts/);
  }
  m.go("2026-12-25T23:59:00-05:00");
  assert.deepEqual((await m.cancel(b)).body, { success: true, refund: 200 });
  assert.deepEqual([refunds(a), refunds(b)], [0, 1]);
  assert.deepEqual(dates(await m.status()), [["2026-12-01", "2026-12-31"]]);
});

test("a planned campaign holds its month until it is cancelled", async (t) => {
  const m = shop(t), a = await m.buy(), b = await m.buy();
  const id = await m.launch(["Now", "2026-12-01", "2026-12-08"], ["Later", "2027-01-10", "2027-01-20"]);
  assert.match((await m.cancel(b)).body.error, /planned in this period: "Later". Cancel the campaign first/);
  assert.equal((await m.cancelCampaign(id, 0)).status, 422); // already gone out
  assert.equal((await m.cancelCampaign(id, 7)).status, 422);
  assert.equal((await m.cancelCampaign("gs_" + "0".repeat(32), 0)).status, 422);
  const row = (await m.history()).campaigns.find((c) => c.name === "Later");
  assert.deepEqual([row.state, row.line, row.orderId], ["Scheduled", 1, id]);
  const offers = JSON.stringify([...col("offers")]);
  assert.equal((await m.cancelCampaign(row.orderId, row.line)).status, 200);
  assert.equal((await m.cancelCampaign(row.orderId, row.line)).status, 200);
  const after = (await m.history()).campaigns;
  assert.deepEqual(after.map((c) => [c.name, c.state, c.cancelledBy]).sort(), [["Later", "Cancelled", "merchant"], ["Now", "Active", undefined]]);
  assert.equal(col("campaigns").get(id).status, "sent");
  assert.equal((await m.cancel(b)).status, 200);
  assert.equal(refunds(b), 1);
  m.go("2027-01-10T00:06:00-05:00");
  await fns.sendDueCampaigns();
  assert.equal(JSON.stringify([...col("offers")]), offers); // the cancelled one never goes out
  assert.equal(refunds(a), 0);
});

test("cancelling one of two planned campaigns leaves the other to go out", async (t) => {
  const m = shop(t);
  await m.buy();
  const id = await m.launch(["One", "2026-12-10", "2026-12-14"], ["Two", "2026-12-12", "2026-12-16"]), before = col("offers").size;
  assert.equal((await m.cancelCampaign(id, 0)).status, 200);
  assert.equal(col("campaigns").get(id).status, "scheduled");
  m.go("2026-12-12T00:06:00-05:00");
  await fns.sendDueCampaigns();
  assert.equal(col("offers").size, before + 1);
  assert.deepEqual((await m.history()).campaigns.map((c) => [c.name, c.state]).sort(), [["One", "Cancelled"], ["Two", "Active"]]);
});

test("a campaign running from one month into the next holds both", async (t) => {
  const m = shop(t), a = await m.buy(), b = await m.buy();
  await m.launch(["Across", "2026-12-20", "2027-01-05"]);
  for (const s of [a, b]) assert.match((await m.cancel(s)).body.error, /planned in this period: "Across"/);
});

test("this month can be cancelled while next month keeps its dates and its planned campaign", async (t) => {
  const m = shop(t), a = await m.buy(), b = await m.buy();
  m.go("2026-12-05T10:00:00-05:00");
  await m.launch(["Late", "2027-01-20", "2027-01-28"]); // planned in January, inside b
  const before = dates(await m.status());
  assert.equal((await m.cancel(a)).status, 200);
  assert.deepEqual(dates(await m.status()), [before[1]]); // b exactly as it was
  assert.deepEqual([refunds(a), refunds(b)], [1, 0]);
  const late = (await m.history()).campaigns.find((c) => c.name === "Late");
  assert.equal(late.state, "Scheduled");
  // Nothing covers the gap before b starts, so nothing can be launched into it.
  await assert.rejects(m.launch(["Gap", "2026-12-10", "2026-12-16"]), /No paid subscription period covers the start of/);
});

test("if Stripe can't be reached, the refund is sent later", async (t) => {
  const m = shop(t), s = await m.buy();
  stripe.refundError = new Error("offline");
  assert.equal((await m.cancel(s)).status, 200);
  stripe.refundError = null;
  assert.equal(refunds(s), 0);
  await fns.sendDueCampaigns();
  await fns.sendDueCampaigns();
  assert.equal(refunds(s), 1);
});

test("a part refund already given isn't paid twice", async (t) => {
  const m = shop(t), s = await m.buy();
  await m.hook("charge.refunded", { id: "ch", payment_intent: s.payment_intent, amount_refunded: 5000 });
  assert.deepEqual((await m.cancel(s)).body, { success: true, refund: 150 });
  assert.equal(stripe.refunds.at(-1).amount, undefined); // everything not refunded yet
  assert.equal((await m.history()).payments[0].refunded, 200);
});

// ---- More scenarios: which periods move, which campaigns keep running ----

test("cancelling the middle of three periods keeps the third's dates and its campaign", async (t) => {
  const m = shop(t), a = await m.buy(), b = await m.buy(), c = await m.buy();
  m.go("2026-12-05T10:00:00-05:00");
  await m.launch(["March", "2027-02-10", "2027-02-20"]); // inside c
  assert.equal((await m.cancel(b)).status, 200);
  assert.deepEqual(dates(await m.status()), [["2026-12-01", "2026-12-31"], ["2027-01-31", "2027-03-01"]]);
  assert.deepEqual([refunds(a), refunds(b), refunds(c)], [0, 1, 0]);
  assert.equal((await m.history()).campaigns.find((x) => x.name === "March").state, "Scheduled");
});

test("a campaign that would run into a gap stops where the paid time stops", async (t) => {
  const m = shop(t); await m.buy(); const b = await m.buy(); await m.buy();
  m.go("2026-12-05T10:00:00-05:00");
  assert.equal((await m.cancel(b)).status, 200); // January is now a gap
  const id = await m.launch(["Into the gap", "2026-12-25", "2027-01-10"]);
  const line = (await call(fns.campaignResult, { sessionId: id }, m.K)).body.summary.lines[0];
  assert.deepEqual([line.validUntil, !!line.endsWithSubscription], ["2026-12-31", true]);
});

test("after cancelling this month, buying again starts after the period still paid for", async (t) => {
  const m = shop(t), a = await m.buy(); await m.buy();
  m.go("2026-12-05T10:00:00-05:00");
  assert.equal((await m.cancel(a)).status, 200);
  assert.equal((await m.status()).nextStartsOn, "2027-01-31"); // shown before paying
  await m.buy();
  assert.deepEqual(dates(await m.status()), [["2027-01-01", "2027-01-30"], ["2027-01-31", "2027-03-01"]]);
});

test("cancelling the same period twice refunds it once", async (t) => {
  const m = shop(t), a = await m.buy();
  assert.equal((await m.cancel(a)).status, 200);
  const again = await m.cancel(a); // a second click, or a retry after a lost connection
  assert.deepEqual([again.status, again.body.refund], [200, 200]); // same answer...
  assert.equal(refunds(a), 1); // ...and no second refund
});

test("cancelling the renewal and then this month leaves nothing active", async (t) => {
  const m = shop(t), a = await m.buy(), b = await m.buy();
  m.go("2026-12-05T10:00:00-05:00");
  assert.equal((await m.cancel(b)).status, 200);
  assert.equal((await m.cancel(a)).status, 200);
  const st = await m.status();
  assert.deepEqual([st.active, st.periods], [false, []]);
  assert.deepEqual([refunds(a), refunds(b)], [1, 1]);
  await assert.rejects(m.launch(["Late", "2026-12-10", "2026-12-16"]));
});
