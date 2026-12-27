// The campaign subscription: a fixed price for 30 days, paid up front, covering
// any number of campaigns. A renewal is another 30 days, starting when the
// subscription ends. Nothing renews by itself. Pure date and
// price rules only; index.js does the payments and storage.
const { merchantTimeZone, zoneClock } = require("./campaignAudience");

const DAYS = 30;
const MAX_PERIODS = 1; // each payment is for one period; older ones may hold more
/** A paid renewal can be cancelled up to this many days before it starts. */
const NOTICE_DAYS = 7;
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
 * refund. Days already gone by stay used. Periods paid for after it keep
 * their dates: a merchant who cancels this month and keeps next month's
 * period (and the campaign planned in it) gets exactly that, with a gap in
 * between. `refunded` is everything refunded so far, so the same refund
 * reported twice changes nothing. Returns only the changed payment, whole.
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
  return [{ ...paid, endsAtMs, endsOn, daysRefunded, refundedSmallestUnit: refunded, refundedAtMs: now }];
}

/** Paid for while the subscription was still running, so it started, or will start, when that ended. */
const isRenewal = (p) => p.renewal !== undefined ? p.renewal : p.startsAtMs > p.createdAtMs;

/** A subscriber's campaigns in one order that aren't cancelled: when each runs, and whether it's yet to go out. */
function campaignTimes(order, merchant, now) {
  const clock = zoneClock(merchantTimeZone(merchant)), results = (order.results && order.results.lines) || [];
  return !order.viaSubscription || !Array.isArray(order.lines) ? [] : order.lines.flatMap((l, i) => {
    const sent = results[i] && results[i].sent !== null;
    if (results[i] && results[i].cancelled) return [];
    const startsAtMs = Math.max(order.createdAtMs, l.startsOn ? clock.startOfDay(l.startsOn) : 0);
    return [{ name: l.name, startsAtMs, endsAtMs: l.validUntil ? clock.endOfDay(l.validUntil) : startsAtMs + 14 * DAY_MS, planned: !sent && startsAtMs > now }];
  });
}

/**
 * Why a merchant can't cancel a payment now, or null if they can. A period can
 * be cancelled only while no campaign runs in it, and a renewal only up to a
 * week before it starts. Campaigns in other periods don't matter: those
 * periods keep their dates (see afterRefund). `campaigns` come from
 * campaignTimes.
 */
function cancelProblem(payments, id, campaigns, merchant, now) {
  const p = payments.find((x) => x.id === id);
  if (!p || p.endsAtMs <= now || (p.refundedSmallestUnit || 0) >= p.amountPaidSmallestUnit) return "This subscription period is already over.";
  if (isRenewal(p) && dayAt(now, merchant) > addDays(dayAt(p.startsAtMs + 1000, merchant), -NOTICE_DAYS)) {
    return "A renewal can only be cancelled at least one week before it starts.";
  }
  const names = (list) => list.map((c) => `"${c.name}"`).join(", ");
  const inside = campaigns.filter((c) => c.startsAtMs < p.endsAtMs && c.endsAtMs > p.startsAtMs), gone = inside.filter((c) => !c.planned);
  if (gone.length) return `You have already run a campaign in this period: ${names(gone)}. A period with a campaign in it can't be cancelled or refunded.`;
  if (inside.length) return `You have a campaign planned in this period: ${names(inside)}. Cancel the campaign first, then you can cancel this period.`;
  return null;
}

/** The payment whose days include this moment, or undefined. */
const paymentAt = (payments, ms) => payments.find((p) => p.startsAtMs <= ms && ms < p.endsAtMs);

/**
 * How far paid time runs without a break from this moment: the end of the
 * payment covering it, carried on through any payment that starts right as
 * the one before ends. A campaign must stop there — a cancelled period can
 * leave a gap before a later one, and the gap isn't paid for. Returns
 * { endsAtMs, endsOn } (what capPlan needs), or null if nothing covers it.
 */
function coverFrom(payments, ms) {
  let cur = paymentAt(payments, ms);
  if (!cur) return null;
  const live = payments.filter((p) => p.endsAtMs > p.startsAtMs).sort((a, b) => a.startsAtMs - b.startsAtMs);
  for (const next of live) if (next.startsAtMs <= cur.endsAtMs && next.endsAtMs > cur.endsAtMs) cur = next;
  return { endsAtMs: cur.endsAtMs, endsOn: cur.endsOn };
}

/** Whichever of two ends ({ endsAtMs, endsOn } or null) comes first. */
const earlierEnd = (a, b) => (!a ? b : !b ? a : a.endsAtMs <= b.endsAtMs ? a : b);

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

module.exports = { NOTICE_DAYS, isRenewal, campaignTimes, cancelProblem, DAYS, MAX_PERIODS, PRICE, period, capPlan, afterRefund, paymentAt, coverFrom, earlierEnd, paidPeriod };
