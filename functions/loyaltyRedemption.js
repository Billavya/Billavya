// =============================================================================
// Loyalty point redemption — the spend half of the balance receiveInvoice
// already accrues.
//
// Until now loyaltyPoints was accrual-only: points went in, nothing came out,
// and lookupLoyalty could only read the total. This module is the arithmetic
// and the rules; the endpoint in index.js does the Firestore transaction.
//
// Kept as a separate, dependency-free module so the rules can be tested
// without a network, an emulator, or a project on the Blaze plan.
//
// Money is handled in WHOLE CENTS throughout. 0.1 + 0.2 !== 0.3 in binary
// floating point, and a loyalty balance that drifts by a cent a transaction
// is the kind of bug that surfaces as an angry merchant six months later.
// =============================================================================

/** Points a customer must hold before any redemption is allowed. */
const MIN_REDEEMABLE_POINTS = 100;

/** Cents each point is worth. 1 point = 1 cent keeps the maths explainable. */
const CENTS_PER_POINT = 1;

/**
 * Most a redemption may cover, as a fraction of the bill. A customer paying
 * entirely in points leaves the merchant with card fees and no revenue, and
 * removes the card transaction a card-linked offer would need. Merchants can
 * tighten this; they cannot remove it.
 */
const DEFAULT_MAX_BILL_FRACTION = 0.5;

/** Points must be spent in blocks, so the UI never shows "redeem 7 points". */
const REDEEM_BLOCK = 50;

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
}

/**
 * Works out what a customer may actually redeem against one bill.
 *
 * Returns the decision rather than applying it — the caller re-checks the
 * balance inside a transaction, because this function cannot know whether a
 * concurrent sale spent the same points a moment ago.
 *
 * @param {object} o
 * @param {number} o.balancePoints   points held at this merchant
 * @param {number} o.requestedPoints points the POS wants to spend, or 0 for "as much as allowed"
 * @param {number} o.billCents       bill total in cents, BEFORE redemption
 * @param {number} [o.maxBillFraction]
 * @param {number} [o.centsPerPoint]
 */
function planRedemption(o) {
  const balance = toInt(o && o.balancePoints);
  const bill = toInt(o && o.billCents);
  // `|| CENTS_PER_POINT` would turn an explicit 0 into the default, so a
  // merchant misconfigured to zero would silently redeem at 1c a point.
  // Absent means default; present means honour it, including when invalid.
  const given = o && o.centsPerPoint;
  const perPoint = given === undefined || given === null ? CENTS_PER_POINT : toInt(given);
  const fraction = typeof (o && o.maxBillFraction) === "number" ? o.maxBillFraction : DEFAULT_MAX_BILL_FRACTION;

  if (!Number.isFinite(balance) || balance < 0) return deny("bad_balance");
  if (!Number.isFinite(bill) || bill <= 0) return deny("bad_bill");
  if (perPoint <= 0) return deny("bad_rate");
  if (!(fraction > 0 && fraction <= 1)) return deny("bad_fraction");
  if (balance < MIN_REDEEMABLE_POINTS) {
    return deny("below_minimum", { minimumPoints: MIN_REDEEMABLE_POINTS });
  }

  // Ceiling from the bill, then from the balance, then rounded to a block.
  const capCents = Math.floor(bill * fraction);
  const capFromBill = Math.floor(capCents / perPoint);
  let allowed = Math.min(balance, capFromBill);
  allowed = Math.floor(allowed / REDEEM_BLOCK) * REDEEM_BLOCK;

  if (allowed < REDEEM_BLOCK) return deny("bill_too_small", { minimumPoints: REDEEM_BLOCK });

  // 0 (or absent) means "spend as much as the rules allow".
  const asked = toInt(o && o.requestedPoints);
  let points = !Number.isFinite(asked) || asked <= 0 ? allowed : asked;

  if (points > allowed) {
    // Never silently overspend. Trim and say so.
    points = allowed;
  }
  if (points % REDEEM_BLOCK !== 0) {
    points = Math.floor(points / REDEEM_BLOCK) * REDEEM_BLOCK;
  }
  if (points < REDEEM_BLOCK) return deny("below_block", { blockSize: REDEEM_BLOCK });

  const discountCents = points * perPoint;
  return {
    ok: true,
    points,
    discountCents,
    payableCents: bill - discountCents,
    remainingPoints: balance - points,
    maxAllowedPoints: allowed,
    trimmed: Number.isFinite(asked) && asked > allowed,
    blockSize: REDEEM_BLOCK,
    centsPerPoint: perPoint,
  };
}

function deny(reason, extra) {
  return Object.assign({ ok: false, reason, points: 0, discountCents: 0 }, extra || {});
}

/** Human-readable reason, for the POS screen rather than a log file. */
function explain(reason, extra) {
  switch (reason) {
    case "below_minimum":
      return `A minimum of ${(extra && extra.minimumPoints) || MIN_REDEEMABLE_POINTS} points is needed before redeeming.`;
    case "bill_too_small":
      return "This bill is too small to redeem points against.";
    case "below_block":
      return `Points are redeemed in blocks of ${(extra && extra.blockSize) || REDEEM_BLOCK}.`;
    case "bad_bill":
      return "The bill total is missing or invalid.";
    case "bad_balance":
      return "No points balance was found for this customer at this merchant.";
    case "insufficient":
      return "The balance changed — not enough points remain.";
    default:
      return "Points could not be redeemed.";
  }
}

module.exports = {
  planRedemption,
  explain,
  MIN_REDEEMABLE_POINTS,
  CENTS_PER_POINT,
  REDEEM_BLOCK,
  DEFAULT_MAX_BILL_FRACTION,
};
