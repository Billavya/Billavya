const test = require("node:test");
const assert = require("node:assert/strict");
const { planAttempt, waitMessage, FREE_ATTEMPTS, BASE_WAIT_MS, MAX_WAIT_MS, RESET_AFTER_MS } = require("./signInThrottle");

const T = 1_800_000_000_000;
/** Runs n back-to-back wrong attempts, waiting out each block. */
function fail(n, start = T) {
  let s = null, now = start;
  for (let i = 0; i < n; i++) {
    if (s && s.blockedUntilMs > now) now = s.blockedUntilMs;
    const p = planAttempt(s, now);
    assert.equal(p.allowed, true);
    s = p.next;
  }
  return { s, now };
}

test("the free attempts run back to back", () => {
  let s = null;
  for (let i = 0; i < FREE_ATTEMPTS; i++) {
    const p = planAttempt(s, T + i);
    assert.equal(p.allowed, true);
    s = p.next;
  }
  assert.equal(planAttempt(s, T + FREE_ATTEMPTS).allowed, false);
});

test("the wait doubles, then stops at the cap", () => {
  const w = (n) => { const { s, now } = fail(n); return s.blockedUntilMs - now; };
  assert.equal(w(FREE_ATTEMPTS), BASE_WAIT_MS);
  assert.equal(w(FREE_ATTEMPTS + 1), 2 * BASE_WAIT_MS);
  assert.equal(w(FREE_ATTEMPTS + 9), MAX_WAIT_MS);
});

test("a refused attempt returns nothing to store, so it can't extend the wait", () => {
  const { s, now } = fail(FREE_ATTEMPTS);
  const p = planAttempt(s, now + 1000);
  assert.equal(p.next, undefined);
  assert.equal(p.retryAfterMs, BASE_WAIT_MS - 1000);
});

test("allowed again the moment the wait ends", () => {
  const { s } = fail(FREE_ATTEMPTS);
  assert.equal(planAttempt(s, s.blockedUntilMs - 1).allowed, false);
  assert.equal(planAttempt(s, s.blockedUntilMs).allowed, true);
});

test("an hour of quiet starts over", () => {
  const { s, now } = fail(FREE_ATTEMPTS + 4);
  assert.equal(planAttempt(s, now + RESET_AFTER_MS + 1).next.count, 1);
});

test("missing or malformed state is a clean start", () => {
  for (const bad of [null, undefined, {}, { count: "x", lastAtMs: null }]) {
    assert.equal(planAttempt(bad, T).next.count, 1);
  }
});

test("the message never says zero minutes", () => {
  assert.match(waitMessage(1), /1 minute\./);
  assert.match(waitMessage(61_000), /2 minutes\./);
});
