// =============================================================================
// Pending charge — the handshake between a till and a customer's phone.
//
// The merchant scans, the server writes one of these, and the customer's app
// (already open on the QR screen, already holding a Firestore subscription)
// flips to show the total. The customer answers, and the till reads the
// answer before closing the sale.
//
// The entire reason this exists as a state machine rather than a flag: if the
// customer taps pay while the cashier simultaneously takes cash, somebody is
// charged twice. Exactly one transition out of `pending` may ever win, it is
// decided inside a Firestore transaction, and terminal states never move
// again.
//
//      pending ──pay──────► paid_in_app   till closes as EXTERNAL TENDER
//              ──dismiss──► dismissed     till takes cash/card as normal
//              ──timeout──► expired       till proceeds; the queue never waits
//
// Expiry is evaluated lazily on read rather than by a scheduled job. A cron
// that runs every minute cannot expire a 45-second charge on time, and a
// charge whose deadline has passed is expired whether or not anything has
// written that down yet.
//
// Pure and dependency-free so the rules can be tested without a network.
// =============================================================================

const PENDING = "pending";
const PAID = "paid_in_app";
const DISMISSED = "dismissed";
const EXPIRED = "expired";

const STATES = [PENDING, PAID, DISMISSED, EXPIRED];
const TERMINAL = [PAID, DISMISSED, EXPIRED];

/** A cashier is standing there. Long enough to use Face ID, short enough not to hold a queue. */
const DEFAULT_TTL_MS = 45 * 1000;
const MIN_TTL_MS = 15 * 1000;
const MAX_TTL_MS = 180 * 1000;

const EVENT_TO_STATE = { pay: PAID, dismiss: DISMISSED, timeout: EXPIRED };

function isTerminal(state) {
  return TERMINAL.indexOf(state) !== -1;
}

function clampTtl(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return DEFAULT_TTL_MS;
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Math.trunc(n)));
}

/**
 * The state a charge is actually in right now, which is not always the state
 * stored on it: a `pending` charge past its deadline is already expired, and
 * every reader must agree on that without waiting for a writer.
 */
function effectiveState(charge, now) {
  if (!charge || STATES.indexOf(charge.state) === -1) return null;
  if (charge.state !== PENDING) return charge.state;
  const exp = Number(charge.expiresAtMs);
  if (Number.isFinite(exp) && now > exp) return EXPIRED;
  return PENDING;
}

/**
 * Decides one transition. Returns what the caller should write, or why not.
 *
 * Resolving an already-resolved charge is NOT an error — a POS that retries,
 * or a customer who taps twice, must get the same answer rather than a
 * failure. `alreadyResolved` tells the caller it was a no-op.
 */
function applyEvent(charge, event, now) {
  const current = effectiveState(charge, now);
  if (current === null) return { ok: false, reason: "no_such_charge" };

  const target = EVENT_TO_STATE[event];
  if (!target) return { ok: false, reason: "bad_event", state: current };

  if (isTerminal(current)) {
    // Idempotent when it lands on the same outcome; honest when it does not.
    return {
      ok: true,
      alreadyResolved: true,
      changed: false,
      state: current,
      conflict: current !== target,
    };
  }

  // A pay or dismiss arriving after the deadline loses to the timeout. The
  // till has already moved on by then, and letting a late tap win is how the
  // customer ends up paying for a sale the cashier already took in cash.
  if (event !== "timeout" && current === PENDING) {
    const exp = Number(charge.expiresAtMs);
    if (Number.isFinite(exp) && now > exp) {
      return { ok: true, alreadyResolved: true, changed: false, state: EXPIRED, conflict: true };
    }
  }

  return { ok: true, alreadyResolved: false, changed: true, state: target, conflict: false };
}

/** Shape for a new charge. The caller supplies ids and persists it. */
function newCharge(o) {
  const now = Number(o && o.now) || Date.now();
  const ttl = clampTtl(o && o.ttlMs);
  const bill = Math.trunc(Number(o && o.billCents));
  if (!Number.isFinite(bill) || bill <= 0) return { ok: false, reason: "bad_bill" };
  if (!o || !o.avyayaId) return { ok: false, reason: "bad_customer" };
  if (!o.merchant) return { ok: false, reason: "bad_merchant" };
  return {
    ok: true,
    charge: {
      avyayaId: String(o.avyayaId),
      merchant: String(o.merchant),
      merchantId: o.merchantId ? String(o.merchantId) : null,
      billCents: bill,
      // What the customer is shown. Purely for display; the till owns the maths.
      lines: Array.isArray(o.lines) ? o.lines.slice(0, 12) : [],
      state: PENDING,
      createdAtMs: now,
      expiresAtMs: now + ttl,
      ttlMs: ttl,
    },
  };
}

/** What the till should do, in words a cashier can act on. */
function tillInstruction(state) {
  switch (state) {
    case PAID:
      return "Paid in the app. Close this sale as EXTERNAL TENDER — not cash. Funds settle separately.";
    case DISMISSED:
      return "Customer will pay at the counter. Take cash or card as normal; the discount is already applied.";
    case EXPIRED:
      return "Timed out. Proceed at the terminal as normal.";
    case PENDING:
      return "Waiting for the customer to choose how to pay.";
    default:
      return "Unknown charge.";
  }
}

module.exports = {
  applyEvent, effectiveState, newCharge, isTerminal, clampTtl, tillInstruction,
  PENDING, PAID, DISMISSED, EXPIRED, STATES, TERMINAL,
  DEFAULT_TTL_MS, MIN_TTL_MS, MAX_TTL_MS,
};
