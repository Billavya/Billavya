const test = require("node:test");
const assert = require("node:assert");
const PC = require("./pendingCharge");

const T0 = 1_700_000_000_000;
const pending = (over = {}) => ({
  avyayaId: "AVY-2ZK4-HNRP", merchant: "Naanna Restaurant", billCents: 4475,
  state: PC.PENDING, createdAtMs: T0, expiresAtMs: T0 + 45_000, ...over,
});

test("a new charge starts pending with a sane deadline", () => {
  const r = PC.newCharge({ avyayaId: "AVY-A", merchant: "M", billCents: 4475, now: T0 });
  assert.equal(r.ok, true);
  assert.equal(r.charge.state, PC.PENDING);
  assert.equal(r.charge.expiresAtMs, T0 + PC.DEFAULT_TTL_MS);
});

test("TTL is clamped — nobody holds a queue for an hour", () => {
  assert.equal(PC.clampTtl(10_000), PC.MIN_TTL_MS);
  assert.equal(PC.clampTtl(99_999_999), PC.MAX_TTL_MS);
  assert.equal(PC.clampTtl("nonsense"), PC.DEFAULT_TTL_MS);
  assert.equal(PC.clampTtl(undefined), PC.DEFAULT_TTL_MS);
});

test("a bad charge is refused, not created", () => {
  for (const bad of [{}, { avyayaId: "A", merchant: "M", billCents: 0 },
                     { avyayaId: "A", merchant: "M", billCents: -5 },
                     { merchant: "M", billCents: 100 }, { avyayaId: "A", billCents: 100 }]) {
    assert.equal(PC.newCharge(bad).ok, false, JSON.stringify(bad));
  }
});

test("pay and dismiss each resolve a pending charge", () => {
  const a = PC.applyEvent(pending(), "pay", T0 + 1000);
  assert.deepEqual([a.ok, a.changed, a.state], [true, true, PC.PAID]);
  const b = PC.applyEvent(pending(), "dismiss", T0 + 1000);
  assert.deepEqual([b.ok, b.changed, b.state], [true, true, PC.DISMISSED]);
});

test("THE DOUBLE-CHARGE CASE: only the first transition wins", () => {
  // Customer pays; cashier's till then fires a timeout a moment later.
  const paid = pending({ state: PC.PAID });
  const late = PC.applyEvent(paid, "timeout", T0 + 50_000);
  assert.equal(late.changed, false, "a resolved charge must never move again");
  assert.equal(late.state, PC.PAID);
  assert.equal(late.conflict, true, "and the caller must be told it disagreed");

  // And the reverse: expired first, customer taps pay afterwards.
  const expired = pending({ state: PC.EXPIRED });
  const tapped = PC.applyEvent(expired, "pay", T0 + 60_000);
  assert.equal(tapped.changed, false);
  assert.equal(tapped.state, PC.EXPIRED);
  assert.equal(tapped.conflict, true);
});

test("a tap arriving after the deadline loses to the timeout", () => {
  // Still stored as pending, but the deadline has passed — the till has moved on.
  const r = PC.applyEvent(pending(), "pay", T0 + 46_000);
  assert.equal(r.changed, false);
  assert.equal(r.state, PC.EXPIRED);
  assert.equal(r.conflict, true);
});

test("a tap one millisecond before the deadline still wins", () => {
  const r = PC.applyEvent(pending(), "pay", T0 + 44_999);
  assert.equal(r.changed, true);
  assert.equal(r.state, PC.PAID);
});

test("a stored-pending charge past its deadline reads as expired to everyone", () => {
  assert.equal(PC.effectiveState(pending(), T0 + 10_000), PC.PENDING);
  assert.equal(PC.effectiveState(pending(), T0 + 45_001), PC.EXPIRED);
});

test("repeating the same resolution is idempotent, not an error", () => {
  const r = PC.applyEvent(pending({ state: PC.DISMISSED }), "dismiss", T0 + 2000);
  assert.equal(r.ok, true);
  assert.equal(r.alreadyResolved, true);
  assert.equal(r.changed, false);
  assert.equal(r.conflict, false, "same outcome — no disagreement to report");
});

test("unknown events and unknown charges are refused", () => {
  assert.equal(PC.applyEvent(pending(), "refund", T0).ok, false);
  assert.equal(PC.applyEvent(null, "pay", T0).ok, false);
  assert.equal(PC.applyEvent({ state: "banana" }, "pay", T0).ok, false);
});

test("terminal states are terminal, from every direction", () => {
  for (const from of PC.TERMINAL) {
    for (const ev of ["pay", "dismiss", "timeout"]) {
      const r = PC.applyEvent(pending({ state: from }), ev, T0 + 1000);
      assert.equal(r.changed, false, `${from} + ${ev} must not move`);
      assert.equal(r.state, from);
    }
  }
});

test("the till is told what to do, in every state", () => {
  for (const s of PC.STATES) {
    const msg = PC.tillInstruction(s);
    assert.ok(msg && msg.length > 10, s);
  }
  assert.match(PC.tillInstruction(PC.PAID), /EXTERNAL TENDER/,
    "the cash-up will not balance unless the cashier is told this");
});
