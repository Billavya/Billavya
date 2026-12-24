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
