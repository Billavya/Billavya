// =============================================================================
// Chooses who receives a campaign's offers, and builds those offers.
//
// This used to run in the merchant's browser, which had to download every
// shopper's receipts in the category to do it. That is why /invoices was
// readable by anyone. Here it runs next to the database, and the merchant is
// only told how many shoppers matched: never which ones, or what they bought.
//
// The matching rules were moved from merchant-portal/index.html unchanged,
// apart from two inputs that a browser supplied without saying so: the current
// time and the merchant's time zone ("evening shoppers" means evening where
// the shop is, not in UTC).
//
// Pure functions only. index.js does the reading and writing.
// =============================================================================
const DAY_MS = 86400000;
// Campaigns only ever look at the last 90 days of invoices: every parameter's
// window fits inside it, and chooseAudience drops anything older.
const WINDOW_DAYS = 90;
/** How far back an option looks, in days: "60 days" 60, "2 months" 60, "8 weeks" 56; Infinity for "All time" / "Ever"; null if it isn't a period. */
function lookbackDays(value) {
  const v = String(value).toLowerCase();
  if (/\b(all time|ever)\b/.test(v)) return Infinity;
  let most = null;
  for (const m of v.matchAll(/(\d+)\s*(day|week|month|year)s?\b/g)) {
    const d = Number(m[1]) * { day: 1, week: 7, month: 30, year: 365 }[m[2]];
    most = most === null ? d : Math.max(most, d);
  }
  return most;
}
// Parameters whose options are periods to come, not periods looked back on.
const FORWARD_LOOKING = new Set(["BDAY", "EVE"]);
const TOP_SPENDERS = Symbol("ranked across all of a merchant's shoppers");

// ---- Time, as seen at the shop -------------------------------------------
const PROVINCE_ZONES = {
  ontario: "America/Toronto", quebec: "America/Toronto", nunavut: "America/Toronto",
  manitoba: "America/Winnipeg", saskatchewan: "America/Regina", alberta: "America/Edmonton",
  "northwest territories": "America/Edmonton", "british columbia": "America/Vancouver", yukon: "America/Whitehorse",
  "nova scotia": "America/Halifax", "new brunswick": "America/Halifax", "prince edward island": "America/Halifax",
  "newfoundland and labrador": "America/St_Johns",
};
const CITY_ZONES = { Vancouver: "America/Vancouver", Calgary: "America/Edmonton", Edmonton: "America/Edmonton" };
const CITIES = {
  India: ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"],
  Canada: ["Toronto", "Vancouver", "Calgary", "Ottawa", "Montreal", "Edmonton"],
};
const countryOf = (m) => m.country || "India";

/** Many merchant records only have a street address, so look for a known city in it. */
function merchantCity(m) {
  if (m.city) return m.city;
  const addr = String(m.address || "").toLowerCase();
  return (CITIES[countryOf(m)] || []).find((c) => addr.includes(c.toLowerCase())) || null;
}
function merchantTimeZone(m) {
  if (countryOf(m) !== "Canada") return "Asia/Kolkata";
  return PROVINCE_ZONES[String(m.province || "").trim().toLowerCase()] || CITY_ZONES[merchantCity(m)] || "America/Toronto";
}
function zoneClock(timeZone) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  /** Milliseconds this zone is ahead of UTC at a given moment. */
  const offset = (ms) => {
    const p = {};
    for (const { type, value } of f.formatToParts(ms)) p[type] = Number(value);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  };
  // Offsets only change on the quarter hour, so one lookup serves many receipts.
  const seen = new Map();
  const local = (ms) => {
    const k = Math.floor(ms / 900000);
    if (!seen.has(k)) seen.set(k, offset(ms));
    return new Date(ms + seen.get(k));
  };
  return {
    dayOf: (ms) => local(ms).getUTCDay(),
    hourOf: (ms) => local(ms).getUTCHours(),
    monthName: (ms) => new Date(ms).toLocaleString("en-US", { month: "short", timeZone }),
    /** The first second of a "YYYY-MM-DD" day at the shop. */
    startOfDay: (day) => {
      const utc = Date.parse(day + "T00:00:00Z");
      return utc - offset(utc - offset(utc));
    },
    /** The last second of a "YYYY-MM-DD" day at the shop. */
    endOfDay: (day) => {
      const utc = Date.parse(day + "T23:59:59Z");
      return utc - offset(utc - offset(utc));
    },
  };
}

// ---- The matching rules ---------------------------------------------------
// Each takes (value, scope, profile, city) and returns true, false, or null
// when nothing records what it asks about yet. scope.all is the shopper's
// receipts across the category; scope.mine only those from this merchant.
function matchingRules(now, { dayOf, hourOf, monthName }) {
  function monthsAgoMs(n) { return now - n * 30 * DAY_MS; }
  function daysAgoMs(n) { return now - n * DAY_MS; }
  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  // Keyword dictionaries used to approximate item-category/aisle matching
  // from each invoice's real `items` array — there's no separate per-item
  // category tag in the data model, so this is a best-effort text match
  // against item names, not a guaranteed-exact classification.
  const FOOD_CATEGORY_KEYWORDS = {
    "Breakfast": ["dosa", "idli", "idly", "upma", "pongal", "poha", "paratha", "uttapam", "vada", "kachori", "idiyappam"],
    "Starters": ["starter", "appetizer", "spring roll", "soup", "salad", "tikka", "65", "roll", "kebab", "samosa"],
    "Main Course": ["biryani", "curry", "rice", "noodles", "fried rice", "thali", "pizza", "burger", "naan", "roti", "main", "dal", "paneer"],
    "Desserts": ["dessert", "ice cream", "cake", "gulab jamun", "brownie", "pastry", "kulfi", "sweet", "payasam", "kheer", "jalebi", "rasmalai"],
    "Drinks": ["tea", "coffee", "juice", "soda", "shake", "lassi", "water", "cola", "drink", "buttermilk", "thandai", "chai"],
    // Alias of "Drinks" — the plain category-order criterion (CAT) now uses
    // "Beverages" as its option label to match Campaign requirements-2.xlsx,
    // while the basket-gap criterion (GAP) keeps "Drinks" — same keywords
    // either way, just two label spellings pointing at one real category.
    "Beverages": ["tea", "coffee", "juice", "soda", "shake", "lassi", "water", "cola", "drink", "buttermilk", "thandai", "chai"],
    "Combos": ["combo", "meal box", "platter", "set menu", "thali"],
    "Chef's Specials": ["special", "chef", "signature"],
  };
  const GROCERY_AISLE_KEYWORDS = {
    "Staples": ["rice", "dal", "atta", "flour", "sugar", "salt", "oil", "wheat", "toor"],
    "Fresh Produce": ["banana", "onion", "potato", "tomato", "apple", "vegetable", "fruit", "produce", "mango"],
    "Dairy & Eggs": ["milk", "cheese", "egg", "yogurt", "curd", "paneer", "butter"],
    "Snacks & Beverages": ["chips", "biscuit", "tea", "coffee", "juice", "cola", "snack", "namkeen"],
    "Household": ["detergent", "cleaner", "tissue", "soap", "household", "wipes"],
    "Personal Care": ["shampoo", "toothpaste", "lotion", "personal care", "deodorant", "soap"],
  };

  function buildCustomerIndex(invoices) {
    const byId = {};
    for (const inv of invoices) {
      if (!inv.avyayaId) continue;
      (byId[inv.avyayaId] = byId[inv.avyayaId] || []).push(inv);
    }
    for (const id in byId) byId[id].sort((a, b) => a.createdAtMs - b.createdAtMs);
    return byId;
  }
  function totalSpend(invs, sinceMs) { return invs.filter((i) => i.createdAtMs >= sinceMs).reduce((s, i) => s + (i.total || 0), 0); }
  function mostRecent(invs) { return invs.length ? invs[invs.length - 1].createdAtMs : null; }
  function earliest(invs) { return invs.length ? invs[0].createdAtMs : null; }
  function invoiceItems(inv) {
    // `items` is a real Firestore array on every invoice (confirmed against
    // live data — InvoiceDetailModal.tsx calls .map() on it directly) — not
    // a JSON string. Defensive fallback kept only in case an older or
    // externally-pushed invoice ever has it stringified.
    return Array.isArray(inv.items) ? inv.items : (() => { try { return JSON.parse(inv.items || "[]"); } catch (e) { return []; } })();
  }
  function itemsText(inv) {
    return invoiceItems(inv).map((x) => (x && x.name) || "").join(" ").toLowerCase();
  }
  /**
   * An invoice "matches" a category if either: (a) any item on it carries an
   * explicit `category` field (new — see functions/index.js's receiveInvoice)
   * equal to the target category, exact and authoritative; or, for invoices
   * with no item-level category tagged at all, (b) a best-effort keyword
   * match against item names (the old behavior, kept as a fallback for
   * invoices pushed before this field existed).
   */
  function hasKeywordMatch(invs, keywords, categoryValue) {
    return invs.some((inv) => {
      const items = invoiceItems(inv);
      const anyTagged = items.some((it) => it && it.category);
      if (anyTagged) {
        return items.some((it) => it && it.category && String(it.category).toLowerCase() === String(categoryValue || "").toLowerCase());
      }
      const t = itemsText(inv);
      return keywords.some((k) => t.indexOf(k) !== -1);
    });
  }
  function mostCommonDay(invs) {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    invs.forEach((i) => counts[dayOf(i.createdAtMs)]++);
    let maxI = 0;
    for (let i = 1; i < 7; i++) if (counts[i] > counts[maxI]) maxI = i;
    return maxI;
  }
  function mostCommonOrderType(invs) {
    const m = {};
    invs.forEach((i) => { const k = i.orderType || "Unknown"; m[k] = (m[k] || 0) + 1; });
    let best = null, bestN = 0;
    for (const k in m) if (m[k] > bestN) { best = k; bestN = m[k]; }
    return best;
  }
  function avgGap(invs) {
    if (invs.length < 2) return null;
    let total = 0;
    for (let i = 1; i < invs.length; i++) total += invs[i].createdAtMs - invs[i - 1].createdAtMs;
    return total / (invs.length - 1);
  }
  /** Exact item.category match — no keyword fallback. The three new data-validated criteria below (see scripts/analyze-amma-categories.mjs) only make sense against real category tags, since a keyword guess at "did this item count as a dessert" would undermine the whole point of measuring attach rate precisely. */
  function hasCategoryTag(invs, cat) {
    return invs.some((inv) => invoiceItems(inv).some((it) => it && it.category && String(it.category).toLowerCase() === cat.toLowerCase()));
  }
  function addonRate(invs) {
    if (!invs.length) return 0;
    return invs.filter((i) => hasCategoryTag([i], "Drinks") || hasCategoryTag([i], "Desserts")).length / invs.length;
  }

  function radiusEvaluate(value, scope, profile, city) {
    const all = scope.all;
    return !!(profile && profile.city && city && profile.city === city) ||
           all.some((i) => i.merchantAddress && city && i.merchantAddress.indexOf(city) !== -1);
  }
  function spentMoreThanEvaluate(value, scope) {
    const amt = Number(String(value).replace(/[^\d.]/g, ""));
    return totalSpend(scope.all, monthsAgoMs(1)) >= amt;
  }
  function visitFrequencyEvaluate(value, scope) {
    const n = Number(String(value).replace(/[^\d.]/g, ""));
    return scope.mine.filter((i) => i.createdAtMs >= monthsAgoMs(3)).length >= n;
  }
  function spentMoreThan3MonthsEvaluate(value, scope) {
    const amt = Number(String(value).replace(/[^\d.]/g, ""));
    return totalSpend(scope.mine, monthsAgoMs(3)) >= amt;
  }
  function recentWithinMonthsEvaluate(value, scope) {
    const n = parseInt(value, 10);
    const last = mostRecent(scope.mine);
    return last !== null && last >= monthsAgoMs(n);
  }
  function neverVisitedEvaluate(value, scope) {
    const days = Math.min(lookbackDays(value) || WINDOW_DAYS, WINDOW_DAYS); // "90 days"; older "All time" etc. read as the whole window
    return scope.mine.filter((i) => i.createdAtMs >= now - days * DAY_MS).length === 0;
  }
  function lapsedDaysEvaluate(value, scope) {
    const n = parseInt(value, 10);
    const last = mostRecent(scope.mine);
    return last !== null && last < daysAgoMs(n);
  }
  // Category-wide version of the above: lapsed against EVERY merchant in
  // this category/country (scope.all), not just this one merchant. Still
  // requires a real prior visit somewhere in the category — someone with no
  // history at all is "never visited," a different criterion, not this one.
  function categoryWideLapsedEvaluate(value, scope) {
    const n = parseInt(value, 10);
    const last = mostRecent(scope.all);
    return last !== null && last < daysAgoMs(n);
  }
  function foodCategoryEvaluate(value, scope) { return hasKeywordMatch(scope.mine, FOOD_CATEGORY_KEYWORDS[value] || [], value); }
  function groceryAisleEvaluate(value, scope) { return hasKeywordMatch(scope.mine, GROCERY_AISLE_KEYWORDS[value] || [], value); }
  function birthdayAnniversaryEvaluate(value, scope, profile) {
    if (!profile || !profile.birthMonth) return false;
    return profile.birthMonth === monthName(now);
  }
  function notYetTrackedEvaluate() { return null; } // abandoned-cart / referral — not yet trackable against seeded data
  function foodBasketGapEvaluate(value, scope) {
    const kw = FOOD_CATEGORY_KEYWORDS[value] || [];
    return scope.mine.length > 0 && !hasKeywordMatch(scope.mine, kw, value);
  }
  function groceryBasketGapEvaluate(value, scope) {
    const kw = GROCERY_AISLE_KEYWORDS[value] || [];
    return scope.mine.length > 0 && !hasKeywordMatch(scope.mine, kw, value);
  }
  function habitualDayEvaluate(value, scope) {
    if (scope.mine.length < 3) return false;
    return DAY_NAMES[mostCommonDay(scope.mine)] === value;
  }
  function preferredOrderTypeEvaluate(value, scope) {
    if (value === "Any") return scope.mine.length > 0;
    return mostCommonOrderType(scope.mine) === value;
  }
  function overdueUsualEvaluate(value, scope) {
    const gap = avgGap(scope.mine);
    const last = mostRecent(scope.mine);
    if (gap === null || last === null) return false;
    const n = parseInt(value, 10);
    return (now - last) > gap && (now - last) >= n * DAY_MS;
  }
  function earlyDeclineEvaluate(value, scope) {
    const mine = scope.mine;
    if (mine.length < 4) return false;
    const mid = Math.floor(mine.length / 2);
    const olderGap = avgGap(mine.slice(0, mid + 1));
    const recentGap = avgGap(mine.slice(mid));
    if (!olderGap || !recentGap) return false;
    const mult = value === "Mild slowdown" ? 1.2 : value === "Clear slowdown" ? 1.5 : 2.0;
    return recentGap > olderGap * mult;
  }
  function shrinkingBasketEvaluate(value, scope) {
    const mine = scope.mine;
    if (mine.length < 6) return false;
    const recent3 = mine.slice(-3).reduce((s, i) => s + (i.total || 0), 0) / 3;
    const prior3 = mine.slice(-6, -3).reduce((s, i) => s + (i.total || 0), 0) / 3;
    if (!prior3) return false;
    const pctDrop = ((prior3 - recent3) / prior3) * 100;
    const threshold = value === "10%+ decline" ? 10 : value === "25%+ decline" ? 25 : 40;
    return pctDrop >= threshold;
  }
  function newToNeighborhoodEvaluate(value, scope) {
    const first = earliest(scope.all);
    const n = pbNum(value); // "Last 60 days": parseInt gives NaN and matches nobody
    return first !== null && first >= daysAgoMs(n);
  }
  // ---- Data-validated additions (see scripts/analyze-amma-categories.mjs) ----
  function dryOrderComboEvaluate(value, scope) {
    const n = value.indexOf("3") !== -1 ? 3 : value.indexOf("2") !== -1 ? 2 : 1;
    const mainCourseVisits = scope.mine.filter((i) => hasCategoryTag([i], "Main Course"));
    if (mainCourseVisits.length === 0) return false;
    const recentN = mainCourseVisits.slice(-n);
    return recentN.every((i) => !hasCategoryTag([i], "Drinks") && !hasCategoryTag([i], "Desserts"));
  }
  function addonAttachRateGapEvaluate(value, scope) {
    const mine = scope.mine;
    if (mine.length < 4) return false; // need enough history to establish this customer's own norm
    const days = parseInt(value, 10);
    const since = now - days * DAY_MS;
    const recentVisits = mine.filter((i) => i.createdAtMs >= since);
    if (recentVisits.length < 2) return false;
    const recentRate = addonRate(recentVisits);
    const lifetimeRate = addonRate(mine);
    if (lifetimeRate === 0) return false;
    return recentRate < lifetimeRate * 0.67; // meaningfully below their own norm, not just noise
  }
  function quickVisitUpgradeEvaluate(value, scope) {
    const mine = scope.mine;
    if (mine.length < 2) return false;
    const singleItemCount = mine.filter((i) => invoiceItems(i).length === 1).length;
    const ratio = singleItemCount / mine.length;
    if (value.indexOf("Always") !== -1) return ratio === 1;
    const threshold = value.indexOf("75") !== -1 ? 0.75 : 0.5;
    return ratio > threshold;
  }

  // ---- Grocery campaign playbooks (Dec 2026) --------------------------
  // Behavioural targeting built only from data this merchant already
  // receives: visit timestamps, basket totals, per-item amounts/categories,
  // and the discountCode/discountPct that receiveInvoice stamps on an
  // invoice when an offer is genuinely redeemed. No new collection, and
  // nothing inferred about health, religion, caste or any proxy for them.
  //
  // Every threshold below also carries a minimum-history guard. A rule that
  // fires on one or two invoices isn't measuring a habit, and on a small
  // store it can single out one identifiable shopper — which is the thing
  // the rotating-alias model exists to prevent.

  /** First number in an option label. Two traps this exists to avoid:
   *  parseInt("Last 30 days") is NaN (it stops at the "L"), and amount values
   *  arrive already localised — "₹1,500" — so the separator must be stripped
   *  before matching or the value silently reads as 1. */
  function pbNum(v) {
    const m = String(v).replace(/,/g, "").match(/\d+(\.\d+)?/);
    return m ? Number(m[0]) : NaN;
  }
  /** An offer was actually redeemed on this sale, not merely sent. */
  function pbUsedOffer(inv) { return !!(inv.discountCode || Number(inv.discountPct) > 0); }
  function pbOfferRate(invs) { return invs.length ? invs.filter(pbUsedOffer).length / invs.length : 0; }
  function pbIsWeekend(inv) { const d = dayOf(inv.createdAtMs); return d === 0 || d === 6; }
  function pbBetween(invs, fromMs, toMs) { return invs.filter((i) => i.createdAtMs >= fromMs && i.createdAtMs < toMs); }
  /** Invoices containing at least one item from this aisle. */
  function pbAisleInvoices(invs, aisle) {
    const kw = GROCERY_AISLE_KEYWORDS[aisle] || [];
    return invs.filter((i) => hasKeywordMatch([i], kw, aisle));
  }
  /** Share of money spent in one aisle, from real per-item amounts. Null when
   *  no item on any invoice carries an amount — a 0 would read as "spends
   *  nothing on produce" and wrongly sweep the customer into a gap campaign. */
  function pbAisleSpendShare(invs, aisle) {
    const kw = GROCERY_AISLE_KEYWORDS[aisle] || [];
    let aisleAmt = 0, totalAmt = 0;
    invs.forEach((inv) => invoiceItems(inv).forEach((it) => {
      const amt = Number(it && it.amount) || 0;
      if (!amt) return;
      totalAmt += amt;
      const hit = it && it.category
        ? String(it.category).toLowerCase() === String(aisle).toLowerCase()
        : kw.some((k) => String((it && it.name) || "").toLowerCase().indexOf(k) !== -1);
      if (hit) aisleAmt += amt;
    }));
    return totalAmt > 0 ? aisleAmt / totalAmt : null;
  }

  function topUpShopperEvaluate(value, scope) {
    const recent = scope.mine.filter((i) => i.createdAtMs >= monthsAgoMs(1));
    if (recent.length < 4) return false; // "comes often" is the whole premise
    const avg = recent.reduce((s, i) => s + (i.total || 0), 0) / recent.length;
    return avg < pbNum(value);
  }
  function bigBasketEvaluate(value, scope) {
    if (scope.mine.length < 3) return false; // need history, not one big first shop
    const recent = scope.mine.filter((i) => i.createdAtMs >= monthsAgoMs(1));
    if (recent.length < 1 || recent.length > 2) return false;
    return recent.every((i) => (i.total || 0) >= pbNum(value));
  }
  function weekendOnlyEvaluate(value, scope) {
    const win = scope.mine.filter((i) => i.createdAtMs >= monthsAgoMs(pbNum(value)));
    if (win.length < 3) return false;
    return win.every(pbIsWeekend);
  }
  function eveningShopperEvaluate(value, scope) {
    const mine = scope.mine;
    if (mine.length < 3) return false;
    let hour = pbNum(value);
    if (/p\.?m/i.test(value) && hour < 12) hour += 12;
    return mine.filter((i) => hourOf(i.createdAtMs) >= hour).length / mine.length > 0.6;
  }
  function fullPriceEvaluate(value, scope) {
    if (scope.mine.length < 3) return false;
    const rate = pbOfferRate(scope.mine);
    return /never/i.test(value) ? rate === 0 : rate < pbNum(value) / 100;
  }
  function dealDependentEvaluate(value, scope) {
    if (scope.mine.length < 3) return false;
    return pbOfferRate(scope.mine) > pbNum(value) / 100;
  }
  function offerResponsiveEvaluate(value, scope) {
    const nums = String(value).match(/\d+/g) || [];
    const need = Number(nums[0]), window = Number(nums[1]);
    if (!need || !window) return false;
    const recent = scope.mine.slice(-window);
    if (recent.length < window) return false;
    return recent.filter(pbUsedOffer).length >= need;
  }
  function offerFatiguedEvaluate(value, scope) {
    const n = pbNum(value);
    const recent = scope.mine.slice(-n);
    if (recent.length < n) return false;
    return recent.every((i) => !pbUsedOffer(i));
  }
  function slowStartEvaluate(value, scope) {
    const nums = String(value).match(/\d+/g) || [];
    const maxVisits = Number(nums[0]), weeks = Number(nums[1]);
    if (!maxVisits || !weeks) return false;
    const first = earliest(scope.mine);
    // Only while they're still INSIDE their first weeks — after that the
    // habit either formed or didn't, and this is the wrong campaign.
    if (first === null || now - first > weeks * 7 * DAY_MS) return false;
    return scope.mine.length <= maxVisits;
  }
  function newSingleAisleEvaluate(value, scope) {
    const first = earliest(scope.mine);
    if (first === null || first < daysAgoMs(90)) return false;
    if (!pbAisleInvoices(scope.mine, value).length) return false;
    return Object.keys(GROCERY_AISLE_KEYWORDS).every(function (a) {
      return a === value || pbAisleInvoices(scope.mine, a).length === 0;
    });
  }
  function aisleRestockDueEvaluate(value, scope) {
    const hits = pbAisleInvoices(scope.mine, value);
    if (hits.length < 3) return false; // three purchases before a rhythm exists
    const gap = avgGap(hits), last = mostRecent(hits);
    if (gap === null || last === null) return false;
    return (now - last) > gap * 1.25;
  }
  function visitDeclineEvaluate(value, scope) {
    const half = now - (WINDOW_DAYS / 2) * DAY_MS, start = now - WINDOW_DAYS * DAY_MS;
    const recent = scope.mine.filter((i) => i.createdAtMs >= half).length;
    const prior = pbBetween(scope.mine, start, half).length;
    if (prior < 2) return false; // no baseline to have fallen from
    return ((prior - recent) / prior) * 100 >= pbNum(value);
  }
  function risingSpenderEvaluate(value, scope) {
    const half = now - (WINDOW_DAYS / 2) * DAY_MS, start = now - WINDOW_DAYS * DAY_MS;
    const recent = totalSpend(scope.mine, half);
    const prior = pbBetween(scope.mine, start, half).reduce((s, i) => s + (i.total || 0), 0);
    if (prior <= 0) return false;
    return ((recent - prior) / prior) * 100 >= pbNum(value);
  }
  function produceShareGapEvaluate(value, scope) {
    const mine = scope.mine.filter((i) => i.createdAtMs >= monthsAgoMs(3));
    if (mine.length < 3) return false;
    const share = pbAisleSpendShare(mine, "Fresh Produce");
    if (share === null) return false; // untagged baskets — can't claim a gap
    return share * 100 < pbNum(value);
  }
  function aisleSpendFallEvaluate(value, scope) {
    const half = now - (WINDOW_DAYS / 2) * DAY_MS, start = now - WINDOW_DAYS * DAY_MS;
    const recent = pbAisleInvoices(scope.mine.filter((i) => i.createdAtMs >= half), value).length;
    const prior = pbAisleInvoices(pbBetween(scope.mine, start, half), value).length;
    if (prior < 2) return false;
    return recent < prior * 0.7;
  }

  return {
    Food: {
      basic: {
        RAD: radiusEvaluate,
        BG1: notYetTrackedEvaluate,
        SPD: spentMoreThanEvaluate,
        REC: recentWithinMonthsEvaluate,
        NEV: neverVisitedEvaluate,
        LAP: lapsedDaysEvaluate,
      },
      standard: {
        CAT: foodCategoryEvaluate,
        BDAY: birthdayAnniversaryEvaluate,
        ABN: notYetTrackedEvaluate,
        GAP: foodBasketGapEvaluate,
        BG2: notYetTrackedEvaluate,
        DAY: habitualDayEvaluate,
        DRY: dryOrderComboEvaluate,
        FRQ: visitFrequencyEvaluate,
        ATC: addonAttachRateGapEvaluate,
        QCK: quickVisitUpgradeEvaluate,
      },
      premium: {
        LTV: TOP_SPENDERS,
        TS3: spentMoreThan3MonthsEvaluate,
        REF: notYetTrackedEvaluate,
        PRF: preferredOrderTypeEvaluate,
        OVR: overdueUsualEvaluate,
        DEC: earlyDeclineEvaluate,
        CWL: categoryWideLapsedEvaluate,
        NEW: newToNeighborhoodEvaluate,
      },
    },
    Groceries: {
      basic: {
        RAD: radiusEvaluate,
        BG1: notYetTrackedEvaluate,
        SPD: spentMoreThanEvaluate,
        REC: recentWithinMonthsEvaluate,
        NEV: neverVisitedEvaluate,
        LAP: lapsedDaysEvaluate,
      },
      standard: {
        CAT: groceryAisleEvaluate,
        BDAY: birthdayAnniversaryEvaluate,
        ABN: notYetTrackedEvaluate,
        GAP: groceryBasketGapEvaluate,
        BG2: notYetTrackedEvaluate,
        DAY: habitualDayEvaluate,
        FRQ: visitFrequencyEvaluate,
        TUP: topUpShopperEvaluate,
        WKD: weekendOnlyEvaluate,
        EVE: eveningShopperEvaluate,
        FUL: fullPriceEvaluate,
        SLO: slowStartEvaluate,
        NSA: newSingleAisleEvaluate,
        RST: aisleRestockDueEvaluate,
      },
      premium: {
        LTV: TOP_SPENDERS,
        TS3: spentMoreThan3MonthsEvaluate,
        REF: notYetTrackedEvaluate,
        PRF: preferredOrderTypeEvaluate,
        OVR: overdueUsualEvaluate,
        SHR: shrinkingBasketEvaluate,
        CWL: categoryWideLapsedEvaluate,
        NEW: newToNeighborhoodEvaluate,
        VDC: visitDeclineEvaluate,
        BWK: bigBasketEvaluate,
        PRO: produceShareGapEvaluate,
        GRW: risingSpenderEvaluate,
        CFL: aisleSpendFallEvaluate,
        DEA: dealDependentEvaluate,
        RSP: offerResponsiveEvaluate,
        FTG: offerFatiguedEvaluate,
        STK: notYetTrackedEvaluate,
        SBR: notYetTrackedEvaluate,
        BLY: notYetTrackedEvaluate,
      },
    },
  };
}

/** Rules a merchant may use on a plan: each tier includes the ones below it. */
function rulesFor(rules, category, tierKey) {
  const c = rules[category];
  if (!c) return {};
  if (tierKey === "basic") return { ...c.basic };
  if (tierKey === "standard") return { ...c.basic, ...c.standard };
  return { ...c.basic, ...c.standard, ...c.premium };
}

// ---- What the merchant asked for ------------------------------------------
const MAX_WEEKS = 4; // for a campaign paid for on its own; a subscriber's can run until the subscription ends
const MAX_DAYS_AHEAD = 90;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (d) => typeof d === "string" && DAY_RE.test(d) && !Number.isNaN(Date.parse(d));
/** Weeks to pay for between two dates. Part of a week counts as a week. */
const weeksBetween = (from, to) => Math.max(1, Math.ceil((Date.parse(to) - Date.parse(from)) / (7 * DAY_MS)));
const CODE_RE = /^AVY-[A-Z]{3}-[A-Z]{3}-\d{1,2}-\d{2,}-\d{2,}$/;
const text = (v, max) => String(v == null ? "" : v).trim().slice(0, max);

/**
 * Checks a campaign plan sent by the portal and keeps only what is needed.
 * Returns { plan } or { problem }: a sentence for the merchant. Runs before
 * payment, so nobody pays for a campaign that can't be sent.
 *
 * plan = { mode, tierKey, lines: [{ name, code, startsOn, validUntil, weeks, tier, criteria }] }
 * Each line is one campaign: all of its criteria must match. Its offers go out
 * on startsOn, or right away if it has none.
 */
function readPlan(raw, merchant, now, { subscriber = false } = {}) {
  const bad = (problem) => ({ problem });
  if (!raw || !["dense", "simple", "cart"].includes(raw.mode) || !Array.isArray(raw.lines) || !raw.lines.length) {
    return bad("Your campaign details are missing. Please refresh the page and set it up again.");
  }
  if (raw.lines.length > 60) return bad("That's too many campaigns for one order.");
  const clock = zoneClock(merchantTimeZone(merchant));
  const tierKey = raw.mode === "dense" ? text(raw.tierKey, 20) : "custom";
  if (!["basic", "standard", "premium", "custom"].includes(tierKey)) return bad("Please choose a plan again.");
  const rules = rulesFor(matchingRules(now, clock), merchant.category, tierKey);
  if (raw.mode === "dense" && raw.lines.length !== 1) return bad("Please set up your campaign again.");

  const lines = [];
  for (const l of raw.lines) {
    if (!l || !Array.isArray(l.criteria) || !l.criteria.length || l.criteria.length > 60) return bad("Choose at least one parameter for each campaign.");
    if (!CODE_RE.test(l.code)) return bad("Please refresh the page and set up your campaign again.");
    if (l.validUntil && !(/^\d{4}-\d{2}-\d{2}$/.test(l.validUntil) && clock.endOfDay(l.validUntil) > now)) {
      return bad("The offer's end date has passed. Please choose a later one.");
    }
    const criteria = [];
    for (const c of l.criteria) {
      const code = text(c && c.code, 8), value = text(c && c.value, 80), label = text(c && c.label, 200);
      const pct = Number(c && c.discountPct), cap = Number(c && c.capAmount);
      if (!Object.hasOwn(rules, code) || !value) return bad(`“${label || code}” isn't available on this plan.`);
      if (!(pct >= 1 && pct <= 100)) return bad("Enter a discount from 1 to 100%.");
      if (!(cap > 0)) return bad("Enter the most to take off one bill.");
      if (!FORWARD_LOOKING.has(code) && lookbackDays(value) > WINDOW_DAYS) return bad(`“${label || code}: ${value}” looks back further than 90 days. Please choose 90 days or less.`);
      const short = text(c.short, 60); // the wording on a ready-made campaign's card
      criteria.push({ code, value, label, ...(short && { short }), discountPct: pct, capAmount: cap });
    }
    // A rule with no data behind it excludes nobody. On its own it would send
    // the offer to every shopper in the category.
    const usable = criteria.some((c) => {
      if (rules[c.code] === TOP_SPENDERS) return true;
      return rules[c.code](c.value, { all: [], mine: [] }, null, null) !== null;
    });
    if (!usable) return bad(`GiN can't find shoppers by “${criteria[0].label}” yet. Please add or choose another parameter.`);

    const t = l.tier || {};
    const startsOn = raw.mode === "cart" && l.startsOn ? l.startsOn : null;
    if (startsOn) {
      if (!isDay(startsOn) || !isDay(l.validUntil)) return bad("Choose a start date and an end date for each campaign.");
      if (l.validUntil < startsOn) return bad("A campaign's end date must be on or after its start date.");
      // A day's grace, for a browser in another time zone or a checkout around midnight.
      if (clock.endOfDay(startsOn) < now - DAY_MS) return bad("A campaign's start date has passed. Please choose a later one.");
      if (!subscriber && clock.startOfDay(startsOn) > now + (MAX_DAYS_AHEAD + 1) * DAY_MS) return bad(`Choose a start date in the next ${MAX_DAYS_AHEAD} days.`);
      if (!subscriber && weeksBetween(startsOn, l.validUntil) > MAX_WEEKS) return bad(`A campaign can run for up to ${MAX_WEEKS} weeks. Please choose an earlier end date.`);
    }
    // Worked out here, never taken from the page: it sets the price.
    const weeks = startsOn ? weeksBetween(startsOn, l.validUntil) : Math.min(MAX_WEEKS, Math.max(1, parseInt(l.weeks, 10) || 1));
    if (raw.mode === "cart" && !startsOn && !(l.validUntil && clock.endOfDay(l.validUntil) <= now + (weeks * 7 + 1) * DAY_MS)) {
      return bad("A campaign runs longer than the weeks chosen. Please add it to your cart again.");
    }
    lines.push({
      name: text(l.name, 120), code: l.code, ...(startsOn && { startsOn }), validUntil: l.validUntil || null, weeks, criteria,
      tier: {
        key: text(t.key, 20), label: text(t.label, 80), offerText: text(t.offerText, 300),
        ...(t.minBill !== undefined && { minBill: Math.max(0, Number(t.minBill) || 0) }),
      },
    });
  }
  return { plan: { mode: raw.mode, tierKey, lines } };
}

/** How many parameters (or parameter-weeks, for a cart) the merchant pays for. */
function pricedCount(plan) {
  return plan.lines.reduce((n, l) => n + l.criteria.length * (plan.mode === "cart" ? l.weeks : 1), 0);
}

// ---- Who gets it ----------------------------------------------------------
/**
 * @param invoices every receipt in the merchant's country and category
 * @param profiles shoppers' profiles
 * @returns per line { matched: [GiN IDs], unsupported: [labels] }, and how many shoppers were considered
 */
function chooseAudience(plan, merchant, invoices, profiles, now) {
  const rules = rulesFor(matchingRules(now, zoneClock(merchantTimeZone(merchant))), merchant.category, "premium");
  const city = merchantCity(merchant);
  const profileOf = new Map(profiles.filter((p) => p.avyayaId).map((p) => [p.avyayaId, p]));

  const shoppers = new Map();
  // "Up to 90 days" counts whole days at the shop: everything from the start of the day 90 days ago.
  const zone = merchantTimeZone(merchant);
  const since = zoneClock(zone).startOfDay(new Date(now - WINDOW_DAYS * DAY_MS).toLocaleDateString("en-CA", { timeZone: zone }));
  for (const inv of invoices) {
    if (!inv.avyayaId || !(inv.createdAtMs >= since && inv.createdAtMs <= now)) continue;
    if (!shoppers.has(inv.avyayaId)) shoppers.set(inv.avyayaId, { all: [] });
    shoppers.get(inv.avyayaId).all.push(inv);
  }
  for (const s of shoppers.values()) {
    s.all.sort((a, b) => a.createdAtMs - b.createdAtMs);
    s.mine = s.all.filter((i) => i.merchant === merchant.businessName);
  }
  const ranked = [...shoppers].map(([id, s]) => ({ id, total: s.mine.reduce((n, i) => n + (i.total || 0), 0) }))
    .filter((x) => x.total > 0).sort((a, b) => b.total - a.total);
  const topSpenders = (value) => {
    const share = Number((/\d+(\.\d+)?/.exec(value) || [])[0]) / 100;
    return new Set(ranked.slice(0, Math.max(1, Math.ceil(ranked.length * share))).map((x) => x.id));
  };

  const lines = plan.lines.map((line) => {
    const checks = line.criteria.map((c) => {
      const rule = rules[c.code];
      if (rule !== TOP_SPENDERS) return { c, test: (id, s) => rule(c.value, s, profileOf.get(id), city) };
      const top = topSpenders(c.value);
      return { c, test: (id) => top.has(id) };
    });
    const unsupported = new Set(), matched = [];
    for (const [id, s] of shoppers) {
      let ok = true;
      for (const { c, test } of checks) {
        const r = test(id, s);
        if (r === null) unsupported.add(c.label);
        else if (!r) { ok = false; break; }
      }
      if (ok) matched.push(id);
    }
    return { matched, unsupported: [...unsupported] };
  });
  return { totalCustomers: shoppers.size, lines };
}

// ---- What they get --------------------------------------------------------
const currencySymbol = (country) => (country === "Canada" ? "$" : "₹");

/** Keep "On bills over $60" as it is: the till reads the minimum bill from it. */
function offerTerms(minSpend, symbol, cap, untilMs, timeZone) {
  return "Up to " + symbol + Number(cap).toLocaleString("en-US") + " off." +
    (minSpend ? " On bills over " + symbol + Number(minSpend).toLocaleString("en-US") + "." : "") +
    " Valid until " + new Date(untilMs).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone }) + ".";
}

/** The offer document for one campaign line, without the shopper's ID. */
function buildOffer(line, merchant, now) {
  const timeZone = merchantTimeZone(merchant), country = countryOf(merchant);
  const { discountPct, capAmount } = line.criteria[0];
  // SPD, "spent more than", is the one parameter that is also a condition on
  // the next bill. A ready-made campaign sets its own minimum instead.
  let minSpend = null;
  if (line.tier.minBill !== undefined) minSpend = line.tier.minBill || null;
  else {
    const spd = line.criteria.find((c) => c.code === "SPD");
    minSpend = (spd && Number(spd.value.replace(/[^\d.]/g, ""))) || null;
  }
  const expiresAtMs = line.validUntil ? zoneClock(timeZone).endOfDay(line.validUntil) : now + 14 * DAY_MS;
  const address = merchant.address || "";
  return {
    country,
    folder: merchant.category,
    pct: discountPct + "% OFF",
    merchant: merchant.businessName,
    desc: line.tier.offerText
      ? line.tier.offerText + " " + offerTerms(minSpend, currencySymbol(country), capAmount, expiresAtMs, timeZone)
      : "Automated " + line.tier.label + " campaign match",
    exp: "Ends " + new Date(expiresAtMs).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone }),
    campaignTier: line.tier.key,
    criterion: line.criteria.map((c) => c.label + ": " + c.value).join(" · "),
    code: line.code,
    minSpend,
    capAmount,
    createdAtMs: now,
    // Already active: the shopper was picked for it, so there is nothing to browse and tap.
    activated: true,
    activatedAtMs: now,
    expiresAtMs,
    merchantAddress: address,
    locationMapUrl: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(address || merchant.businessName || ""),
  };
}

module.exports = { WINDOW_DAYS, lookbackDays, readPlan, pricedCount, chooseAudience, buildOffer, offerTerms, merchantTimeZone, zoneClock, matchingRules };
