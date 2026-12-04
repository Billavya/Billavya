const test = require("node:test");
const assert = require("node:assert");
const { planRedemption, REDEEM_BLOCK, MIN_REDEEMABLE_POINTS } = require("./loyaltyRedemption");

const bill = (c) => ({ billCents: c });

test("a healthy balance redeems the full allowed amount", () => {
  const r = planRedemption({ balancePoints: 500, requestedPoints: 0, ...bill(4800) });
  assert.equal(r.ok, true);
  assert.equal(r.points, 500);          // 500 pts = $5.00, under half of $48
  assert.equal(r.discountCents, 500);
  assert.equal(r.payableCents, 4300);
  assert.equal(r.remainingPoints, 0);
});

test("redemption is capped at half the bill", () => {
  const r = planRedemption({ balancePoints: 100000, requestedPoints: 0, ...bill(4800) });
  assert.equal(r.ok, true);
  assert.equal(r.discountCents, 2400, "never more than 50% of a $48 bill");
  assert.equal(r.payableCents, 2400);
  assert.ok(r.remainingPoints > 0, "the rest of the balance survives");
});

test("a request above the cap is trimmed, never silently overspent", () => {
  const r = planRedemption({ balancePoints: 100000, requestedPoints: 9000, ...bill(4800) });
  assert.equal(r.ok, true);
  assert.equal(r.points, 2400);
  assert.equal(r.trimmed, true, "the caller must be able to tell the customer");
});

test("points are spent in whole blocks", () => {
  const r = planRedemption({ balancePoints: 177, requestedPoints: 177, ...bill(10000) });
  assert.equal(r.ok, true);
  assert.equal(r.points % REDEEM_BLOCK, 0);
  assert.equal(r.points, 150);
  assert.equal(r.remainingPoints, 27, "the odd 27 stay on the balance");
});

test("below the minimum balance, nothing is redeemable", () => {
  const r = planRedemption({ balancePoints: MIN_REDEEMABLE_POINTS - 1, requestedPoints: 0, ...bill(10000) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "below_minimum");
  assert.equal(r.discountCents, 0);
});

test("a bill too small to cover one block is refused", () => {
  // 50 pts = 50c, which is more than half of a 80c bill
  const r = planRedemption({ balancePoints: 5000, requestedPoints: 0, ...bill(80) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "bill_too_small");
});

test("a merchant may tighten the cap but the bill still rules", () => {
  const r = planRedemption({ balancePoints: 100000, requestedPoints: 0, billCents: 10000, maxBillFraction: 0.1 });
  assert.equal(r.ok, true);
  assert.equal(r.discountCents, 1000, "10% of $100");
});

test("the payable amount can never go negative or exceed the bill", () => {
  for (const b of [100, 999, 1000, 4800, 123456]) {
    for (const bal of [0, 99, 100, 500, 7777, 1e6]) {
      const r = planRedemption({ balancePoints: bal, requestedPoints: 0, billCents: b });
      if (!r.ok) continue;
      assert.ok(r.payableCents >= 0, `payable went negative: bill ${b} bal ${bal}`);
      assert.ok(r.payableCents <= b, `payable exceeded the bill: ${b}`);
      assert.ok(r.discountCents <= Math.floor(b * 0.5));
      assert.ok(r.remainingPoints >= 0, "balance went negative");
      assert.equal(r.points + r.remainingPoints, bal, "points must be conserved");
    }
  }
});

test("everything is integer cents — no floating point drift", () => {
  const r = planRedemption({ balancePoints: 333, requestedPoints: 0, billCents: 1999 });
  if (r.ok) {
    assert.equal(r.discountCents, Math.trunc(r.discountCents));
    assert.equal(r.payableCents, Math.trunc(r.payableCents));
    assert.equal(r.points, Math.trunc(r.points));
  }
});

test("rubbish input is refused rather than throwing", () => {
  for (const bad of [{}, { balancePoints: -5, billCents: 100 }, { balancePoints: 500, billCents: 0 },
                     { balancePoints: 500, billCents: -100 }, { balancePoints: "x", billCents: "y" },
                     { balancePoints: 500, billCents: 1000, maxBillFraction: 0 },
                     { balancePoints: 500, billCents: 1000, maxBillFraction: 2 },
                     { balancePoints: 500, billCents: 1000, centsPerPoint: 0 }]) {
    const r = planRedemption(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.discountCents, 0);
  }
  assert.equal(planRedemption(null).ok, false);
  assert.equal(planRedemption(undefined).ok, false);
});

test("a different point rate is honoured", () => {
  const r = planRedemption({ balancePoints: 1000, requestedPoints: 0, billCents: 20000, centsPerPoint: 5 });
  assert.equal(r.ok, true);
  assert.equal(r.points, 1000);
  assert.equal(r.discountCents, 5000, "1000 pts at 5c each");
});
