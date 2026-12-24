// What a merchant sees of their own campaigns and payments.
const test = require("node:test");
const assert = require("node:assert/strict");
const { col, call } = require("./testing/fakeFirebase");
const fns = require("./index");

const DAY = 86400000, now = Date.now();
const day = (n) => new Date(now + n * DAY).toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
for (const x of ["a", "b"]) col("merchants").set(x, { email: x + "@x.com", businessName: x, category: "Groceries", country: "Canada", city: "Toronto", apiKey: "key-" + x });
const line = (name, validUntil, share) => ({ name, validUntil, share, weeks: 1, message: "Hi", code: "C", discountPct: 10, capAmount: 5, minBill: 0, criteria: [{ label: "Lapsed", value: "30 days" }] });
const order = (id, more) => col("campaigns").set(id, { merchantEmail: "a@x.com", country: "Canada", status: "sent", stripeSessionId: id, createdAtMs: now, amountPaidSmallestUnit: 3000, ...more });
const get = async (k) => call(fns.merchantOrders, null, { apiKey: k, method: "GET" });

test("only signed in, and only their own", async () => {
  order("cs_theirs", { merchantEmail: "b@x.com", lines: [line("Theirs", day(3), 1)] });
  assert.equal((await get()).status, 401);
  const { body } = await get("key-a");
  assert.deepEqual([body.campaigns, body.payments], [[], []]);
});

test("campaigns with their state today, and payments without the ones a subscription covers", async () => {
  order("cs_two", { createdAtMs: now - DAY, submissionReference: "REF-1", lines: [line("Running", day(0), 1 / 3), line("Over", day(-1), 2 / 3)], results: { totalCustomers: 9, lines: [{ sent: 4, unsupported: [] }, { sent: 0, unsupported: [] }] } });
  order("gs_sub", { viaSubscription: true, amountPaidSmallestUnit: 0, status: "failed", lines: [line("Subbed", day(3), 1)] });
  order("cs_older_pages", { createdAtMs: now - 3 * DAY, status: "submitted", tier: "Basic", amountPaidSmallestUnit: 4000, criteria: [] });
  order("cs_first_orders", { createdAtMs: now - 4 * DAY, status: "paid", tier: "Premium", amountPaidSmallestUnit: 5000 });
  col("subscriptions").set("cs_test_subscription", { merchantEmail: "a@x.com", periods: 2, amountPaidSmallestUnit: 40000, createdAtMs: now - 2 * DAY, endsOn: day(58), stripeSessionId: "cs_test_subscription" });
  const { status, body } = await get("key-a");
  assert.equal(status, 200);
  assert.deepEqual(body.campaigns.map((c) => [c.name, c.state, c.method, c.price, c.sent, c.reference, c.summary]), [
    ["Subbed", "Sending", "Subscription", 0, null, "GS_SUB", true],
    ["Running", "Active", "Pay per use", 10, 4, "REF-1", true], ["Over", "Ended", "Pay per use", 20, 0, "REF-1", true],
    ["Basic", "Received", "Pay per use", 40, null, "_OLDER_PAGES", false],
    ["Premium", "Received", "Pay per use", 50, null, "FIRST_ORDERS", false],
  ]);
  assert.deepEqual(body.payments.map((p) => [p.type, p.amount, p.names]), [
    ["Pay per use", 30, ["Running", "Over"]], ["Subscription", 400, ["60 days of unlimited campaigns"]], ["Pay per use", 40, ["Basic"]], ["Pay per use", 50, ["Premium"]],
  ]);
  assert.equal(JSON.stringify(body).includes("@"), false);
});
