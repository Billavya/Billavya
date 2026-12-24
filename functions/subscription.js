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
  const startsAtMs = currentEndMs > now ? currentEndMs : now;
  const lastDay = new Date(Date.parse(dayAt(startsAtMs, merchant)) + periods * DAYS * DAY_MS).toISOString().slice(0, 10);
  return { startsAtMs, endsAtMs: zoneClock(merchantTimeZone(merchant)).endOfDay(lastDay), endsOn: lastDay };
}

/** Shortens any campaign that would run past the end of the subscription. */
function capPlan(plan, sub, merchant, now) {
  const clock = zoneClock(merchantTimeZone(merchant));
  const endOf = (l) => (l.validUntil ? clock.endOfDay(l.validUntil) : now + 14 * DAY_MS);
  return { ...plan, lines: plan.lines.map((l) => (endOf(l) >= sub.endsAtMs ? { ...l, validUntil: sub.endsOn, endsWithSubscription: true } : l)) };
}

module.exports = { DAYS, MAX_PERIODS, PRICE, period, capPlan };
