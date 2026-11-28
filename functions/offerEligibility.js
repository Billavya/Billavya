// Server-side copy of src/utils/offerEligibility.ts (the app) and
// offerValue() in pos-web / pos-web-grocery (the web POS), so receiveInvoice
// decides "does this offer apply to this bill, and what is it worth?" with
// the same rules the customer and the cashier see. If one copy changes, the
// others must change with it.
//
// Used by receiveInvoice to stop "offer burning": an offer is only marked
// redeemed when it genuinely applies to the bill AND the POS actually gave a
// discount. See selectOfferToRedeem() below.

const CURRENCY_SYMBOL_BY_COUNTRY = { India: "₹", Canada: "$" };

const FREE_ITEM_GROUPS = {
  // from pos-web (Food)
  dessert: ["Gulab Jamun", "Sweet Lassi"],
  // from pos-web-grocery
  snack: ["Lay's Chips (90 g)", "Parle-G Biscuits (200 g)"],
  beverage: ["Real Fruit Juice (1 L)", "Tata Tea Gold (250 g)", "Nescafé Coffee (100 g)"],
  dairy: ["Full Cream Milk (1 L)", "Brown Eggs (6 pcs)"],
  produce: ["Bananas (1 dozen)", "Tomatoes (1 kg)", "Onions (1 kg)", "Potatoes (1 kg)"],
};

const CATEGORY_KEYWORDS = [
  { phrase: "dessert", group: "dessert" },
  { phrase: "fresh produce", group: "produce" },
  { phrase: "produce", group: "produce" },
  { phrase: "dairy", group: "dairy" },
  { phrase: "snack", group: "snack" },
  { phrase: "beverage", group: "beverage" },
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findCategoryGroup(desc) {
  const lower = String(desc || "").toLowerCase();
  const hit = CATEGORY_KEYWORDS.find((c) => lower.includes(c.phrase));
  return hit ? hit.group : null;
}

function findMinSpendInDesc(desc, currencySymbol) {
  const re = new RegExp(`(?:over|above)\\s*${escapeRegExp(currencySymbol)}\\s*([\\d,]+)`, "i");
  const m = re.exec(String(desc || ""));
  return m ? parseInt(m[1].replace(/,/g, ""), 10) || 0 : 0;
}

/**
 * What `offer` is worth against this bill, in currency units. 0 means it
 * does not apply (under the minimum spend, no matching category item, or a
 * perk with no bill-value impact).
 *
 * Minimum spend comes from the offer's structured `minSpend` field (set by
 * the merchant portal's "spent more than ___" criterion) or, like the app
 * and web POS, from an "over ₹300" phrase in its description.
 */
function evaluateOfferValue(offer, items, subtotal, country) {
  const currencySymbol = CURRENCY_SYMBOL_BY_COUNTRY[country] || CURRENCY_SYMBOL_BY_COUNTRY.India;
  const pct = String((offer && offer.pct) || "").trim();
  const structuredMin = typeof offer.minSpend === "number" && offer.minSpend > 0 ? offer.minSpend : 0;
  const minSpend = Math.max(structuredMin, findMinSpendInDesc(offer.desc, currencySymbol));
  const list = Array.isArray(items) ? items : [];

  if (minSpend > 0 && subtotal < minSpend) return 0;

  const pctMatch = /^(\d+(?:\.\d+)?)\s*%\s*off$/i.exec(pct);
  if (pctMatch) {
    const pctNum = parseFloat(pctMatch[1]);
    const cap = typeof offer.capAmount === "number" && offer.capAmount > 0 ? offer.capAmount : null;
    const group = findCategoryGroup(offer.desc);
    let base = subtotal;
    if (group) {
      const groupItems = FREE_ITEM_GROUPS[group] || [];
      base = list.filter((it) => groupItems.includes(it.name)).reduce((s, it) => s + it.unit * it.qty, 0);
      if (base <= 0) return 0;
    }
    const raw = Math.round(base * (pctNum / 100));
    return cap != null ? Math.min(raw, cap) : raw;
  }

  const freeMatch = /^free\s+(.+)$/i.exec(pct);
  if (freeMatch) {
    const group = FREE_ITEM_GROUPS[freeMatch[1].toLowerCase().replace(/\s+/g, "")];
    const candidates = group ? list.filter((it) => group.includes(it.name)) : [];
    if (!candidates.length) return 0;
    return candidates.reduce((a, b) => (b.unit < a.unit ? b : a)).unit;
  }

  return 0;
}

/**
 * Picks the one offer (if any) that this sale should mark as redeemed when
 * the POS did not send an explicit discountCode.
 *
 * Rules — any failure means NOTHING is redeemed and the customer keeps every
 * offer:
 *  - The POS must have actually given a discount (`posDiscount > 0`).
 *  - The offer must carry a redeemable `code`, belong to this merchant, be
 *    unredeemed, unexpired at the sale time, and not created after the sale.
 *  - Its computed value against this bill must be > 0.
 *  - Among those, the offer whose value is closest to the POS's own discount
 *    wins (ties go to the larger value) — that is the offer the cashier most
 *    plausibly applied.
 *
 * Returns { offer, value } or null.
 */
function selectOfferToRedeem({ offers, merchantName, items, subtotal, posDiscount, saleTimeMs, country }) {
  if (!(typeof posDiscount === "number" && posDiscount > 0)) return null;
  let best = null;
  for (const offer of offers || []) {
    if (!offer || !offer.code) continue;
    if (offer.merchant !== merchantName) continue;
    if (offer.redeemedAtMs) continue;
    if (offer.expiresAtMs && offer.expiresAtMs < saleTimeMs) continue;
    if (typeof offer.createdAtMs === "number" && saleTimeMs && offer.createdAtMs > saleTimeMs) continue;
    const value = evaluateOfferValue(offer, items, subtotal, country);
    if (!(value > 0)) continue;
    const gap = Math.abs(value - posDiscount);
    if (!best || gap < best.gap || (gap === best.gap && value > best.value)) best = { offer, value, gap };
  }
  return best ? { offer: best.offer, value: best.value } : null;
}

module.exports = { evaluateOfferValue, selectOfferToRedeem };
