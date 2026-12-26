// The campaign subscription: a fixed price for each 30 days, paid up front,
// covering any number of campaigns. Nothing renews by itself. Pure date and
// price rules only; index.js does the payments and storage.
const { merchantTimeZone, zoneClock } = require("./campaignAudience");

const DAYS = 30;
const MAX_PERIODS = 12;
/** Price of 30 days, in whole currency units. A country that isn't here can't subscribe. */
const PRICE = { Canada: 200 };
const DAY_MS = 86400000;

/** "YYYY-MM-DD" at the shop. */
const dayAt = (ms, merchant) => new Date(ms).toLocaleDateString("en-CA", { timeZone: merchantTimeZone(merchant) });

/**
 * When a payment made now starts and ends. It begins on the day of payment, or
 * where a running subscription leaves off, and lasts to the end of the last
 * day: paid on Dec 1, it covers campaigns through Dec 31.
 */
function period(periods, currentEndMs, merchant, now) {
  return span(currentEndMs > now ? currentEndMs : now, periods * DAYS, merchant);
}
function span(startsAtMs, days, merchant) {
  if (days <= 0) return { startsAtMs, endsAtMs: startsAtMs, endsOn: dayAt(startsAtMs, merchant) };
  const endsOn = addDays(dayAt(startsAtMs, merchant), days);
  return { startsAtMs, endsAtMs: zoneClock(merchantTimeZone(merchant)).endOfDay(endsOn), endsOn };
}
const addDays = (day, n) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * What a refund does to a merchant's payments ([{ id, ...subscriptions record }]).
 * It takes back its share of the days it paid for: all of them for a full
 * refund. Days already gone by stay used, and time bought after it moves
 * earlier to close the gap. `refunded` is everything refunded so far, so the
 * same refund reported twice changes nothing. Returns only the changed
 * payments, whole.
 */
function afterRefund(payments, id, refunded, merchant, now) {
  const paid = payments.find((p) => p.id === id);
  if (!paid || refunded <= (paid.refundedSmallestUnit || 0)) return [];
  const all = refunded >= paid.amountPaidSmallestUnit, bought = paid.periods * DAYS;
  const daysRefunded = all ? bought : Math.floor((bought * refunded) / paid.amountPaidSmallestUnit);
  const more = daysRefunded - (paid.daysRefunded || 0);
  let endsOn = addDays(paid.endsOn, -more), endsAtMs = zoneClock(merchantTimeZone(merchant)).endOfDay(endsOn);
  const earliest = Math.min(paid.endsAtMs, Math.max(now, paid.startsAtMs));
  if (more <= 0 && !all) ({ endsOn, endsAtMs } = paid);
  else if (all || endsAtMs < earliest) { endsAtMs = earliest; endsOn = dayAt(earliest, merchant); }
  const changed = [{ ...paid, endsAtMs, endsOn, daysRefunded, refundedSmallestUnit: refunded, refundedAtMs: now }];
  if (endsAtMs === paid.endsAtMs) return changed;
  let end = endsAtMs;
  for (const next of payments.filter((p) => p.id !== id && p.startsAtMs >= paid.endsAtMs).sort((a, b) => a.startsAtMs - b.startsAtMs)) {
    const moved = { ...next, ...span(end, next.periods * DAYS - (next.daysRefunded || 0), merchant) };
    changed.push(moved);
    end = moved.endsAtMs;
  }
  return changed;
}

/** The payment whose days include this moment, or undefined. */
const paymentAt = (payments, ms) => payments.find((p) => p.startsAtMs <= ms && ms < p.endsAtMs);

/** A payment's days as the merchant sees them. Time bought early starts the day after the time before it. */
function paidPeriod(p, merchant, now) {
  const refunded = (p.refundedSmallestUnit || 0) / 100;
  if (!p.startsAtMs) return { startsOn: null, endsOn: p.endsOn || null, refunded, state: null };
  const state = refunded && p.refundedSmallestUnit >= p.amountPaidSmallestUnit ? "Refunded" : p.startsAtMs > now ? "Upcoming" : p.endsAtMs > now ? "Active" : "Ended";
  return { startsOn: dayAt(p.startsAtMs + 1000, merchant), endsOn: p.endsOn, refunded, state };
}

/** Shortens any campaign that would run past the end of the subscription. */
function capPlan(plan, sub, merchant, now) {
  const clock = zoneClock(merchantTimeZone(merchant));
  const endOf = (l) => (l.validUntil ? clock.endOfDay(l.validUntil) : now + 14 * DAY_MS);
  return { ...plan, lines: plan.lines.map((l) => (endOf(l) >= sub.endsAtMs ? { ...l, validUntil: sub.endsOn, endsWithSubscription: true } : l)) };
}

module.exports = { DAYS, MAX_PERIODS, PRICE, period, capPlan, afterRefund, paymentAt, paidPeriod };
