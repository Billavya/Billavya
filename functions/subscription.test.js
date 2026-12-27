const test = require("node:test");
const assert = require("node:assert/strict");
const { period, capPlan } = require("./subscription");
const shop = { country: "Canada", city: "Toronto" };
const at = (s) => Date.parse(s);

test("paid on Dec 1, a subscription runs through Dec 31, shop time", () => {
  const p = period(1, 0, shop, at("2026-12-01T21:00:00-05:00")); // already Dec 2 in UTC
  assert.equal(p.endsOn, "2026-12-31");
  assert.equal(p.endsAtMs, at("2026-12-31T23:59:59-05:00"));
});
test("longer periods add 30 days each, across a clock change", () => {
  const p = period(3, 0, shop, at("2026-12-24T09:00:00-05:00"));
  assert.equal(p.endsOn, "2027-03-24");
  assert.equal(p.endsAtMs, at("2027-03-24T23:59:59-04:00"));
});
test("paying early adds to the end; paying late starts today", () => {
  const first = period(1, 0, shop, at("2026-12-01T10:00:00-05:00"));
  const early = period(1, first.endsAtMs, shop, at("2026-12-20T10:00:00-05:00"));
  assert.equal(early.endsOn, "2027-01-30");
  assert.equal(early.startsAtMs, first.endsAtMs);
  assert.equal(period(1, first.endsAtMs, shop, at("2027-01-10T10:00:00-05:00")).endsOn, "2027-02-09");
});
test("no campaign runs past the subscription", () => {
  const now = at("2026-12-24T10:00:00-05:00");
  const sub = period(1, 0, shop, at("2026-12-01T10:00:00-05:00"));
  const got = capPlan({ mode: "cart", lines: [{ validUntil: "2027-01-07" }, { validUntil: "2026-12-28" }, { validUntil: null }] }, sub, shop, now).lines;
  assert.deepEqual(got.map((l) => [l.validUntil, !!l.endsWithSubscription]), [["2026-12-31", true], ["2026-12-28", false], ["2026-12-31", true]]);
});

// ---- Cancelling a period: later periods keep their dates ----
const S = require("./subscription");
const DAY = 86400000;
function twoPeriods() {
  const shop = { country: "Canada" };
  const now = Date.parse("2026-12-27T15:00:00Z");
  const p1 = { id: "p1", ...S.period(1, 0, shop, now - DAY), periods: 1, amountPaidSmallestUnit: 20000, createdAtMs: now - DAY, renewal: false };
  const p2 = { id: "p2", ...S.period(1, p1.endsAtMs, shop, now - DAY), periods: 1, amountPaidSmallestUnit: 20000, createdAtMs: now - DAY, renewal: true };
  return { shop, now, p1, p2 };
}

test("a current period with no campaign can be cancelled while a campaign is planned in the next one", () => {
  const { shop, now, p1, p2 } = twoPeriods();
  const planned = [{ name: "Feb deals", startsAtMs: p2.startsAtMs + 5 * DAY, endsAtMs: p2.startsAtMs + 15 * DAY, planned: true }];
  assert.equal(S.cancelProblem([p1, p2], "p1", planned, shop, now), null);
});

test("refunding the current period leaves the next period's dates as they were", () => {
  const { shop, now, p1, p2 } = twoPeriods();
  const changed = S.afterRefund([p1, p2], "p1", p1.amountPaidSmallestUnit, shop, now);
  assert.deepEqual(changed.map((c) => c.id), ["p1"]);
  assert.equal(changed[0].endsAtMs, now);
  // the campaign planned in p2 is still covered by p2
  const left = [changed[0], p2];
  assert.equal(S.paymentAt(left, p2.startsAtMs + 5 * DAY).id, "p2");
  // and nothing covers the gap
  assert.equal(S.paymentAt(left, now + DAY), undefined);
});

test("a period with a campaign planned in it still can't be cancelled", () => {
  const { shop, now, p1, p2 } = twoPeriods();
  const planned = [{ name: "New year", startsAtMs: now + 3 * DAY, endsAtMs: now + 10 * DAY, planned: true }];
  assert.match(S.cancelProblem([p1, p2], "p1", planned, shop, now), /campaign planned in this period/);
});

test("a period where a campaign has already run can't be cancelled", () => {
  const { shop, now, p1, p2 } = twoPeriods();
  const ran = [{ name: "Boxing day", startsAtMs: now - DAY / 2, endsAtMs: now + 5 * DAY, planned: false }];
  assert.match(S.cancelProblem([p1, p2], "p1", ran, shop, now), /already run a campaign/);
});

test("a renewal still needs a week's notice", () => {
  const { shop, p1, p2 } = twoPeriods();
  const fewDaysBefore = p2.startsAtMs - 3 * DAY;
  assert.match(S.cancelProblem([p1, p2], "p2", [], shop, fewDaysBefore), /at least one week/);
});
