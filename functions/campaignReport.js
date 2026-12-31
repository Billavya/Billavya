// =============================================================================
// GiN Campaign Offers Report: the merchant's own record of every offer their
// campaigns sent. One row per offer: the campaign's category and settings, the
// code the shopper sees in the app, the campaign code, the offer terms, its
// status, and the merchant's own invoices that put the shopper into the
// campaign.
//
// Two rules hold this file together:
//   1. A merchant never sees a shopper's GiN ID. Shoppers appear as a reference
//      (S-XXXXXX) that is stable within one merchant and means nothing outside it.
//   2. A merchant only sees their own invoices. Parameters that look at a
//      shopper's activity across GiN (new to GiN, spend at every restaurant, and
//      so on) say so; the other merchants' bills are never listed.
// Evidence only looks at the three months before the offer was sent.
// =============================================================================
const crypto = require("crypto");

const REPORT_NAME = "GiN Campaign Offers Report";
const DAY_MS = 86400000;
const WINDOW_DAYS = 90;

// The tab each ready-made campaign sits under on the merchant's page
// (merchant-portal PLAYBOOK / PB_FOOD `goal`). Orders keep the campaign's name,
// not its tab, so the report looks it up here.
const CATEGORY = {
  Groceries: {
    "Bring back regulars who've gone quiet": "Win back", "One last welcome back": "Win back",
    "Catch regulars who are slipping away": "Win back", "Win back an aisle": "Win back",
    "Turn a first visit into a habit": "New shoppers", "Show new shoppers a second aisle": "New shoppers",
    "Spend more, save more": "Bigger baskets", "Turn quick trips into a full shop": "Bigger baskets", "Fill the missing aisle": "Bigger baskets",
    "Running-low reminder": "Right time", "Move weekend shoppers to a quiet weekday": "Right time",
    "Dinner on the way home": "Right time", "Festival and holiday shop": "Right time",
    "Thank your best customers": "Loyalty", "Give big weekly shoppers a mid-week reason": "Loyalty",
    "Reward frequent visitors": "Loyalty", "Encourage rising spenders": "Loyalty", "Reward an aisle's regulars": "Loyalty",
  },
  Food: {
    "Bring back regulars who've gone quiet": "Retention", "Nudge guests who are overdue": "Retention",
    "Catch guests who are slowing down": "Retention", "Tempt people who've stopped eating out": "Retention",
    "Spend more, save more": "Retention", "Reward frequent visitors": "Retention", "Bring back the extras": "Retention",
    "Add a drink or something sweet": "Growth & Upsell", "Turn a quick bite into a meal": "Growth & Upsell",
    "Introduce a new part of the menu": "Growth & Upsell", "Remind guests of their usual day": "Growth & Upsell",
    "Reward fans of a menu category": "Growth & Upsell", "Thank your best guests": "Growth & Upsell",
    "Reward guests past a set spend": "Growth & Upsell",
    "Invite local diners to try you": "New customers", "Turn a first visit into a second": "New customers",
    "Win over people who dine out a lot": "New customers",
    "Birthday month treat": "Occasion & Channel", "Match how they like to order": "Occasion & Channel",
  },
};
function categoryFor(merchantCategory, campaignName) {
  return (CATEGORY[merchantCategory] || {})[campaignName] || "Custom";
}

// Parameters decided by a shopper's activity across GiN, not at this merchant.
const GIN_WIDE = new Set(["RAD", "SPD", "NEV", "CWL", "NEW", "BDAY"]);

/** The reference a merchant sees instead of a GiN ID: stable per merchant, meaningless elsewhere. */
function shopperRef(avyayaId, merchantEmail) {
  return "S-" + crypto.createHash("sha256").update(`${String(merchantEmail).toLowerCase()}|${avyayaId}`).digest("hex").slice(0, 6).toUpperCase();
}
/** The code the customer app shows on an offer (src/components/OfferDetailModal.tsx activationCode). */
function appCode(offerId) {
  return "AVL-" + String(offerId).replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase();
}

const KEYWORDS = {
  Breakfast: ["dosa", "idli", "idly", "upma", "pongal", "poha", "paratha", "uttapam", "vada", "kachori", "idiyappam"],
  Starters: ["starter", "appetizer", "spring roll", "soup", "salad", "tikka", "65", "roll", "kebab", "samosa"],
  "Main Course": ["biryani", "curry", "rice", "noodles", "fried rice", "thali", "pizza", "burger", "naan", "roti", "main", "dal", "paneer"],
  Desserts: ["dessert", "ice cream", "cake", "gulab jamun", "brownie", "pastry", "kulfi", "sweet", "payasam", "kheer", "jalebi", "rasmalai"],
  Drinks: ["tea", "coffee", "juice", "soda", "shake", "lassi", "water", "cola", "drink", "buttermilk", "thandai", "chai"],
  Combos: ["combo", "meal box", "platter", "set menu", "thali"],
  "Chef's Specials": ["special", "chef", "signature"],
  Staples: ["rice", "dal", "atta", "flour", "sugar", "salt", "oil", "wheat", "toor"],
  "Fresh Produce": ["banana", "onion", "potato", "tomato", "apple", "vegetable", "fruit", "produce", "mango"],
  "Dairy & Eggs": ["milk", "cheese", "egg", "yogurt", "curd", "paneer", "butter"],
  "Snacks & Beverages": ["chips", "biscuit", "tea", "coffee", "juice", "cola", "snack", "namkeen"],
  Household: ["detergent", "cleaner", "tissue", "soap", "household", "wipes"],
  "Personal Care": ["shampoo", "toothpaste", "lotion", "personal care", "deodorant", "soap"],
};
KEYWORDS.Beverages = KEYWORDS.Drinks;
const items = (inv) => (Array.isArray(inv.items) ? inv.items : []);
/** The item on a bill that belongs to `cat`, by its tag, or by name on older untagged bills. */
function itemIn(inv, cat) {
  const list = items(inv), want = String(cat).toLowerCase();
  if (list.some((x) => x && x.category)) return list.find((x) => x && x.category && String(x.category).toLowerCase() === want) || null;
  const kw = KEYWORDS[cat] || [];
  return list.find((x) => x && kw.some((k) => String(x.name || "").toLowerCase().includes(k))) || null;
}
const hasAddOn = (inv) => !!(itemIn(inv, "Drinks") || itemIn(inv, "Desserts"));
const num = (v) => Number((/\d+(\.\d+)?/.exec(String(v)) || [])[0]);

/**
 * The shopper's own bills at this merchant that count towards one parameter,
 * as of `at` (when the offer was sent). `mine` is sorted oldest first and
 * already limited to the three months before `at`.
 */
function basisFor(code, value, mine, at) {
  const since = (days) => mine.filter((i) => i.createdAtMs >= at - days * DAY_MS);
  const last = mine.length ? [mine[mine.length - 1]] : [];
  switch (code) {
    case "REC": case "LAP": case "OVR": return last;
    case "FRQ": case "TS3": case "LTV": case "DEC": case "SLO": case "SHR": case "QCK": case "PRF": case "DAY": case "GAP": case "VDC": return mine;
    case "CAT": return mine.filter((i) => itemIn(i, value));
    case "NSA": case "CFL": case "RST": return mine;
    case "ATC": return mine;
    case "DRY": { const n = /3/.test(value) ? 3 : /2/.test(value) ? 2 : 1; return mine.filter((i) => itemIn(i, "Main Course")).slice(-n); }
    case "TUP": case "WKD": case "EVE": case "BWK": case "GRW": return since(30);
    case "NEW": return since(num(value)); // their bills here since they became new to GiN
    default: return [];
  }
}

const settingsText = (line) => (line.criteria || []).map((c) => `${c.label || c.code}: ${c.value}`).join("; ");
const dayText = (ms, timeZone) => new Date(ms).toLocaleDateString("en-CA", { timeZone });

/**
 * Builds the report rows.
 *   merchant: { email, businessName, category, country }
 *   orders:   this merchant's `campaigns` records
 *   offers:   the offers those campaigns sent (any extra are ignored)
 *   invoices: this merchant's invoices (bills at other merchants are ignored)
 */
function buildCampaignReport({ merchant, orders, offers, invoices, now = Date.now(), timeZone = "America/Toronto", from = null, to = null }) {
  const symbol = merchant.country === "Canada" ? "$" : "₹";
  const mineAll = invoices.filter((i) => i.merchant === merchant.businessName && i.avyayaId).sort((a, b) => a.createdAtMs - b.createdAtMs);
  const byShopper = new Map();
  for (const i of mineAll) (byShopper.get(i.avyayaId) || byShopper.set(i.avyayaId, []).get(i.avyayaId)).push(i);
  const lineByCode = new Map();
  for (const o of orders) if (o.merchantEmail === merchant.email) for (const l of o.lines || []) if (l.code) lineByCode.set(l.code, { line: l, order: o });

  const rows = [];
  for (const off of offers) {
    const hit = lineByCode.get(off.code);
    if (!hit || off.merchant !== merchant.businessName) continue; // not this merchant's campaign
    const at = off.createdAtMs || hit.order.sentAtMs || hit.order.createdAtMs;
    if (from && at < from) continue;
    if (to && at > to) continue;
    const mine = (byShopper.get(off.avyayaId) || []).filter((i) => i.createdAtMs <= at && i.createdAtMs >= at - WINDOW_DAYS * DAY_MS);
    const used = new Map(), wide = [];
    for (const c of hit.line.criteria || []) {
      if (GIN_WIDE.has(c.code)) wide.push(c.label || c.code); // decided across GiN; only this shop's own bills are listed
      for (const inv of basisFor(c.code, c.value, mine, at)) used.set(inv.invoiceNo || "(no number)", inv);
    }
    const basis = [...used.values()].sort((a, b) => a.createdAtMs - b.createdAtMs);
    const status = off.redeemedAtMs ? `Redeemed ${dayText(off.redeemedAtMs, timeZone)}`
      : off.expiresAtMs && off.expiresAtMs < now ? "Expired" : "Active";
    rows.push({
      sentOn: dayText(at, timeZone),
      category: categoryFor(merchant.category, hit.line.name),
      campaign: hit.line.name || "Your campaign",
      settings: settingsText(hit.line),
      shopper: shopperRef(off.avyayaId, merchant.email),
      appCode: appCode(off.id || off._id),
      campaignCode: off.code,
      offer: `${hit.line.discountPct}% off, up to ${symbol}${hit.line.capAmount}${hit.line.minBill ? ` on bills over ${symbol}${hit.line.minBill}` : ""}`,
      validUntil: hit.line.validUntil || (off.expiresAtMs ? dayText(off.expiresAtMs, timeZone) : ""),
      status,
      invoiceCount: basis.length,
      invoices: basis.map((i) => i.invoiceNo || "(no number)").join(", "),
      note: wide.length ? `Also uses activity across GiN (${wide.join(", ")}); bills at other merchants aren't shown.` : "",
    });
  }
  rows.sort((a, b) => (a.sentOn < b.sentOn ? 1 : a.sentOn > b.sentOn ? -1 : a.campaign.localeCompare(b.campaign) || a.shopper.localeCompare(b.shopper)));
  return rows;
}

/**
 * One row per campaign: offers launched (what the campaign sent when it ran),
 * customers received (those offers still in customers' apps) and customers
 * availed (offers used at the till), with the two rates.
 */
function buildCampaignSummary({ merchant, orders, offers, timeZone = "America/Toronto", from = null, to = null }) {
  const byCode = new Map();
  for (const o of offers) if (o.merchant === merchant.businessName) (byCode.get(o.code) || byCode.set(o.code, []).get(o.code)).push(o);
  const rows = [];
  for (const order of orders) {
    if (order.merchantEmail !== merchant.email || !Array.isArray(order.lines)) continue;
    const results = (order.results && order.results.lines) || [];
    order.lines.forEach((line, i) => {
      if (!line.code) return;
      const sentAt = order.sentAtMs || order.createdAtMs;
      if (from && sentAt < from) return;
      if (to && sentAt > to) return;
      const got = byCode.get(line.code) || [];
      const res = results[i] || {};
      const launched = typeof res.sent === "number" ? res.sent : null; // null: not sent yet
      const received = got.length, availed = got.filter((o) => o.redeemedAtMs).length;
      rows.push({
        sentOn: sentAt ? dayText(sentAt, timeZone) : "", category: categoryFor(merchant.category, line.name), campaign: line.name || "Your campaign",
        settings: settingsText(line), campaignCode: line.code,
        launched: launched === null ? "Not sent yet" : launched, received, availed,
        receivedRate: launched ? pct(received, launched) : "", availedRate: received ? pct(availed, received) : "",
      });
    });
  }
  rows.sort((a, b) => (a.sentOn < b.sentOn ? 1 : a.sentOn > b.sentOn ? -1 : a.campaign.localeCompare(b.campaign)));
  return rows;
}
const pct = (a, b) => `${Math.round((a / b) * 1000) / 10}%`;
const SUMMARY_COLUMNS = [
  ["sentOn", "Sent on"], ["category", "Category"], ["campaign", "Campaign"], ["settings", "Settings"], ["campaignCode", "Campaign code"],
  ["launched", "Offers launched"], ["received", "Customers received"], ["receivedRate", "Received / launched"],
  ["availed", "Customers availed"], ["availedRate", "Availed / received"],
];

const COLUMNS = [
  ["sentOn", "Sent on"], ["category", "Category"], ["campaign", "Campaign"], ["settings", "Settings"],
  ["shopper", "Shopper"], ["appCode", "Code shown in app"], ["campaignCode", "Campaign code"],
  ["offer", "Offer"], ["validUntil", "Valid until"], ["status", "Status"],
  ["invoiceCount", "Invoices"], ["invoices", "Invoice numbers behind it (last 3 months before sending)"], ["note", "Note"],
];
function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** The report as CSV (opens in Excel; BOM so ₹ and accents survive). */
function summaryTotals(summary) {
  const sent = summary.filter((r) => typeof r.launched === "number");
  const T = { launched: sent.reduce((a, r) => a + r.launched, 0), received: summary.reduce((a, r) => a + r.received, 0), availed: summary.reduce((a, r) => a + r.availed, 0) };
  return { sentOn: "", category: "", campaign: "All campaigns", settings: "", campaignCode: "", launched: T.launched, received: T.received, availed: T.availed,
    receivedRate: T.launched ? pct(T.received, T.launched) : "", availedRate: T.received ? pct(T.availed, T.received) : "" };
}
const SUMMARY_NOTE = "Offers launched: what the campaign sent when it ran. Customers received: those offers still in customers' apps. Customers availed: offers used at your till.";
const FOOTNOTE = "Shoppers are shown by a reference that only means something at your business. The app code is what the shopper shows at your till; the campaign code works too.";
const generatedText = (at, timeZone) => new Date(at).toLocaleString("en-CA", { timeZone, timeZoneName: "short" });

function reportCsv(rows, { merchant, generatedAt = Date.now(), timeZone = "America/Toronto", periodText = "All campaigns", summary = [] }) {
  const totals = summaryTotals(summary);
  const lines = [
    csvCell(REPORT_NAME),
    `${csvCell("Merchant")},${csvCell(merchant.businessName)}`,
    `${csvCell("Period")},${csvCell(periodText)}`,
    `${csvCell("Generated")},${csvCell(generatedText(generatedAt, timeZone))}`,
    `${csvCell("Offers")},${rows.length}`,
    "",
    csvCell("Summary by campaign"),
    csvCell(SUMMARY_NOTE),
    SUMMARY_COLUMNS.map(([, h]) => csvCell(h)).join(","),
    ...summary.map((r) => SUMMARY_COLUMNS.map(([k]) => csvCell(r[k])).join(",")),
    SUMMARY_COLUMNS.map(([k]) => csvCell(totals[k])).join(","),
    "",
    csvCell("Every offer"),
    COLUMNS.map(([, h]) => csvCell(h)).join(","),
    ...rows.map((r) => COLUMNS.map(([k]) => csvCell(r[k])).join(",")),
    "",
    csvCell(FOOTNOTE),
  ];
  return "﻿" + lines.join("\r\n");
}

/** The same report as an Excel workbook: a Summary by campaign sheet and an Every offer sheet. */
function reportXlsx(rows, { merchant, generatedAt = Date.now(), timeZone = "America/Toronto", periodText = "All campaigns", summary = [] }) {
  const { buildXlsx } = require("./xlsxWriter");
  const totals = summaryTotals(summary);
  const head = [[REPORT_NAME], ["Merchant", merchant.businessName], ["Period", periodText], ["Generated", generatedText(generatedAt, timeZone)], ["Offers", rows.length], [], [SUMMARY_NOTE]];
  const sumRows = [...head, SUMMARY_COLUMNS.map(([, h]) => h), ...summary.map((r) => SUMMARY_COLUMNS.map(([k]) => r[k])), SUMMARY_COLUMNS.map(([k]) => totals[k])];
  return buildXlsx([
    { name: "Summary by campaign", rows: sumRows, header: head.length, bold: [0, sumRows.length - 1], widths: [12, 16, 34, 34, 24, 10, 10, 11, 10, 11] },
    { name: "Every offer", rows: [COLUMNS.map(([, h]) => h), ...rows.map((r) => COLUMNS.map(([k]) => r[k])), [], [FOOTNOTE]], header: 0, widths: [12, 16, 32, 34, 11, 13, 24, 26, 12, 16, 9, 60, 40] },
  ]);
}

module.exports = { reportXlsx, REPORT_NAME, buildCampaignReport, buildCampaignSummary, SUMMARY_COLUMNS, reportCsv, categoryFor, shopperRef, appCode, basisFor, COLUMNS };
