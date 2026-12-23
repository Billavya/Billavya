// =============================================================================
// Slows down password guessing on merchantSignIn.
//
// Hashing protects passwords if the database leaks. It does nothing against
// someone simply trying passwords through the sign-in form, which until now
// had no limit at all.
//
// Policy: the first FREE_ATTEMPTS wrong passwords cost nothing. After that
// each further attempt starts a wait that doubles from 1 minute up to 15. A
// correct password clears the count, and so does RESET_AFTER_MS of quiet.
//
// The wait is capped at 15 minutes on purpose: attempts are counted per
// account, so a permanent lock would let a stranger lock a merchant out.
// Attempts made DURING a wait are refused without extending it, same reason.
//
// Pure functions only, so the policy is testable without a database. The
// caller (index.js) runs planAttempt() inside a transaction.
// =============================================================================
const FREE_ATTEMPTS = 5;
const BASE_WAIT_MS = 60 * 1000;
const MAX_WAIT_MS = 15 * 60 * 1000;
const RESET_AFTER_MS = 60 * 60 * 1000;

/**
 * Decides whether an attempt may proceed, and what to store if it does.
 * The attempt is counted BEFORE the password is checked, so a burst of
 * simultaneous guesses can't all slip through on the same stale count.
 */
function planAttempt(state, nowMs) {
  const lastAtMs = Number(state && state.lastAtMs) || 0;
  const stale = nowMs - lastAtMs > RESET_AFTER_MS;
  const count = stale ? 0 : Number(state && state.count) || 0;
  const blockedUntilMs = stale ? 0 : Number(state && state.blockedUntilMs) || 0;

  if (blockedUntilMs > nowMs) {
    return { allowed: false, retryAfterMs: blockedUntilMs - nowMs };
  }

  const nextCount = count + 1;
  const over = nextCount - FREE_ATTEMPTS;
  const wait = over >= 0 ? Math.min(BASE_WAIT_MS * 2 ** Math.min(over, 10), MAX_WAIT_MS) : 0;
  return {
    allowed: true,
    next: { count: nextCount, lastAtMs: nowMs, blockedUntilMs: wait ? nowMs + wait : 0 },
  };
}

function waitMessage(retryAfterMs) {
  const m = Math.max(1, Math.ceil(retryAfterMs / 60000));
  return `Too many wrong attempts. Try again in ${m} minute${m === 1 ? "" : "s"}.`;
}

module.exports = { planAttempt, waitMessage, FREE_ATTEMPTS, BASE_WAIT_MS, MAX_WAIT_MS, RESET_AFTER_MS };
