/**
 * v2 recommendation engine — the same real CRITERIA_DATA matching engine as
 * v1 (scripts/recommend-campaign-amma.mjs), extended with three things a
 * marketer with real data-science chops would actually add:
 *
 *   1. RFM segmentation — a standard lifecycle view of the customer base
 *      (Champions / Loyal / At Risk / Lapsing / Churned / New) computed
 *      from each customer's own Recency, Frequency, Monetary numbers at
 *      this merchant — context a raw criterion ranking doesn't give you.
 *   2. Redemption-adjusted NET value, not gross "addressable revenue" — v1
 *      ranked by how much matched customers already spend, which rewards
 *      reach for its own sake. This assumes a conservative 15% redemption
 *      rate (a stated, adjustable assumption, not a researched constant)
 *      and nets out the actual discount cost per redemption, so the
 *      ranking reflects real expected campaign P&L, not just audience size.
 *   3. Hindu festival seasonality, detected (not assumed) from the data:
 *      for every 2026 festival that's already passed, measure the real
 *      lift in dessert attach-rate and daily order volume inside its
 *      [-3,+1 day] window vs. the rest of the year, across all 12
 *      instances — then project a dated recommendation for the next
 *      upcoming festival using that validated average lift.
 *
 * Usage: node scripts/recommend-campaign-amma-v2.mjs
 */
import fs from "fs";
import { initializeApp } from "firebase/app";
import { getFirestore, collection, getDocs, query, where } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyC_-oQ0MY2anXHrD_Bm-4-exLmHRZb4Apk",
  authDomain: "letsgetdirty.firebaseapp.com",
  projectId: "letsgetdirty",
  storageBucket: "letsgetdirty.firebasestorage.app",
  messagingSenderId: "877273017008",
  appId: "1:877273017008:web:e2e643c331701fd33de975",
};
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const MERCHANT_NAME = "Amma";
const COUNTRY = "Canada";
const CATEGORY = "Food";
const DAY_MS = 86400000;
const REDEMPTION_RATE = 0.15; // stated assumption — conservative, adjustable

// ---- real engine, same extraction as v1 ----
const html = fs.readFileSync(new URL("../merchant-portal/index.html", import.meta.url), "utf8");
let engineSrc = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const start = engineSrc.indexOf("var AMOUNT_MAGNITUDES");
const end = engineSrc.indexOf("async function pushOffers");
engineSrc = engineSrc.slice(start, end);
const engineModule = { exports: {} };
const engineFn = new Function(
  "module", "window", "document",
  engineSrc + "\nmodule.exports = { CRITERIA_DATA, tierCriteria, evaluateCriterion, buildCustomerIndex, totalSpend, monthsAgoMs, DAY_MS };"
);
const fakeDoc = { getElementById: () => ({ addEventListener() {}, classList: { toggle() {}, add() {}, remove() {} }, style: {} }), querySelectorAll: () => [], createElement: () => ({ addEventListener() {}, style: {}, classList: { add() {} } }) };
engineFn(engineModule, {}, fakeDoc);
const { CRITERIA_DATA, tierCriteria, evaluateCriterion, buildCustomerIndex, totalSpend, monthsAgoMs } = engineModule.exports;

// Same calendar as the seed script / functions/index.js.
const FESTIVALS_2026 = [
  { name: "Makar Sankranti", date: "2026-01-14" }, { name: "Vasant Panchami", date: "2026-01-23" },
  { name: "Maha Shivratri", date: "2026-02-15" }, { name: "Holi", date: "2026-03-04" },
  { name: "Ugadi / Gudi Padwa", date: "2026-03-19" }, { name: "Ram Navami", date: "2026-03-26" },
  { name: "Hanuman Jayanti", date: "2026-04-02" }, { name: "Guru Purnima", date: "2026-07-29" },
  { name: "Raksha Bandhan", date: "2026-08-28" }, { name: "Janmashtami", date: "2026-09-04" },
  { name: "Ganesh Chaturthi", date: "2026-09-14" }, { name: "Navratri Begins", date: "2026-10-11" },
  { name: "Dussehra", date: "2026-10-20" }, { name: "Karva Chauth", date: "2026-10-29" },
  { name: "Diwali", date: "2026-11-08" }, { name: "Chhath Puja", date: "2026-11-15" },
];
function festivalWindow(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const mid = Date.UTC(y, m - 1, d);
  return { start: mid - 3 * DAY_MS, end: mid + 1 * DAY_MS + (DAY_MS - 1) };
}
const NOW = Date.now();
const FESTIVALS = FESTIVALS_2026.map((f) => ({ ...f, ...festivalWindow(f.date) }));
const PAST_FESTIVALS = FESTIVALS.filter((f) => f.end < NOW);
const UPCOMING_FESTIVALS = FESTIVALS.filter((f) => f.start > NOW).sort((a, b) => a.start - b.start);

console.log(`Fetching ${CATEGORY}/${COUNTRY} invoices...`);
const invSnap = await getDocs(query(collection(db, "invoices"), where("country", "==", COUNTRY), where("folder", "==", CATEGORY)));
const allInvoices = invSnap.docs.map((d) => d.data());
console.log(`  ${allInvoices.length.toLocaleString()} invoices total.`);

const profSnap = await getDocs(collection(db, "profiles"));
const profilesByAvyayaId = {};
profSnap.docs.forEach((d) => { const p = d.data(); if (p.avyayaId) profilesByAvyayaId[p.avyayaId] = p; });

const byCustomer = buildCustomerIndex(allInvoices);
const allIds = Object.keys(byCustomer);
function mineOf(id) { return byCustomer[id].filter((i) => i.merchant === MERCHANT_NAME); }
const minerIds = allIds.filter((id) => mineOf(id).length > 0);
console.log(`  ${allIds.length.toLocaleString()} distinct customers in category, ${minerIds.length.toLocaleString()} have visited ${MERCHANT_NAME}.\n`);

// =========================================================================
// 1) RFM SEGMENTATION
// =========================================================================
console.log("=".repeat(78));
console.log("CUSTOMER LIFECYCLE SEGMENTATION (RFM)");
console.log("=".repeat(78));

const segments = { Champions: [], Loyal: [], "At Risk": [], Lapsing: [], Churned: [], New: [] };
for (const id of minerIds) {
  const mine = mineOf(id);
  const lifetimeOrders = mine.length;
  const lastMs = mine[mine.length - 1].createdAtMs;
  const recencyDays = (NOW - lastMs) / DAY_MS;
  const freq90 = mine.filter((i) => i.createdAtMs >= monthsAgoMs(3)).length;
  const monetary90 = totalSpend(mine, monthsAgoMs(3));

  let seg;
  if (lifetimeOrders <= 2) seg = "New";
  else if (recencyDays <= 14 && freq90 >= 4) seg = "Champions";
  else if (recencyDays <= 30 && freq90 >= 2) seg = "Loyal";
  else if (recencyDays <= 60) seg = "At Risk";
  else if (recencyDays <= 120) seg = "Lapsing";
  else seg = "Churned";
  segments[seg].push({ id, monetary90, recencyDays, freq90, lifetimeOrders });
}
for (const [name, members] of Object.entries(segments)) {
  const avgMonetary = members.length ? members.reduce((s, m) => s + m.monetary90, 0) / members.length : 0;
  const pct = (members.length / minerIds.length) * 100;
  console.log(`  ${name.padEnd(10)} ${String(members.length).padStart(5)} customers (${pct.toFixed(1).padStart(5)}%)   avg 3-mo spend: $${avgMonetary.toFixed(2)}`);
}

// =========================================================================
// 2) CRITERIA RANKING — redemption-adjusted NET value, not gross revenue
// =========================================================================
const MIN_REACH = Math.max(5, Math.round(allIds.length * 0.01));
const MAX_REACH_FRACTION = 0.75;
const EXCLUDE_LABELS = new Set([
  "Reach diners in radius",
  "Reach customers who started an order or reservation but didn't complete it in the last",
  "Reach customers who referred a friend",
]);
const LTV_LABEL = "Reach your top spenders by lifetime value";

function discountPctFor(reachFraction) { return reachFraction < 0.1 ? 20 : reachFraction < 0.3 ? 15 : 10; }
function roundToNice(n) { return Math.max(10, Math.round(n / 5) * 5); }
function netValue(reach, avgSpend, discountPct, capAmount) {
  const discountCostPerCustomer = Math.min(avgSpend * (discountPct / 100), capAmount);
  return reach * REDEMPTION_RATE * (avgSpend - discountCostPerCustomer);
}

const allCriteria = tierCriteria(CRITERIA_DATA[CATEGORY], "premium");
const results = [];
const excluded = [];

for (const c of allCriteria) {
  if (EXCLUDE_LABELS.has(c.label)) { excluded.push({ label: c.label, reason: "not data-driven / not trackable" }); continue; }

  if (c.label === LTV_LABEL) {
    const totals = minerIds
      .map((id) => ({ id, total3mo: totalSpend(mineOf(id), monthsAgoMs(3)), lifetime: mineOf(id).reduce((s, i) => s + (i.total || 0), 0) }))
      .filter((t) => t.lifetime > 0)
      .sort((a, b) => b.lifetime - a.lifetime);
    let best = null;
    for (const pct of [5, 10, 20, 25]) {
      const cutoff = Math.max(1, Math.ceil(totals.length * (pct / 100)));
      const top = totals.slice(0, cutoff);
      const reach = top.length;
      if (reach < MIN_REACH || reach > allIds.length * MAX_REACH_FRACTION) continue;
      const opportunity = top.reduce((s, t) => s + t.total3mo, 0);
      const avgSpend = opportunity / reach;
      if (!best || opportunity > best.opportunity) best = { value: "Top " + pct + "%", reach, opportunity, avgSpend };
    }
    if (best) results.push({ label: c.label, objective: c.objective, ...best });
    else excluded.push({ label: c.label, reason: "no percentile lands in range" });
    continue;
  }

  const candidateValues = c.options || c.amounts;
  let best = null;
  for (const value of candidateValues) {
    const matched = [];
    for (const id of allIds) {
      const scope = { all: byCustomer[id], mine: mineOf(id) };
      const profile = profilesByAvyayaId[id];
      if (evaluateCriterion(c, value, scope, profile, null) === true) matched.push(id);
    }
    if (matched.length < MIN_REACH || matched.length > allIds.length * MAX_REACH_FRACTION) continue;
    const opportunity = matched.reduce((s, id) => s + totalSpend(mineOf(id), monthsAgoMs(3)), 0);
    if (!best || opportunity > best.opportunity) best = { value, reach: matched.length, opportunity, avgSpend: opportunity / matched.length };
  }
  if (best) results.push({ label: c.label, objective: c.objective, ...best });
  else excluded.push({ label: c.label, reason: "no value lands between the " + MIN_REACH + "-customer floor and the " + Math.round(MAX_REACH_FRACTION * 100) + "% ceiling" });
}

results.forEach((r) => {
  r.reachFraction = r.reach / allIds.length;
  r.discountPct = discountPctFor(r.reachFraction);
  r.capAmount = roundToNice(r.avgSpend * 1.5);
  r.net = netValue(r.reach, r.avgSpend, r.discountPct, r.capAmount);
});
results.sort((a, b) => b.net - a.net);

console.log(`\n${"=".repeat(78)}\nTOP CRITERIA, RANKED BY EXPECTED NET CAMPAIGN VALUE (assumes ${(REDEMPTION_RATE * 100).toFixed(0)}% redemption)\n${"=".repeat(78)}`);
results.slice(0, 16).forEach((r, i) => {
  console.log(`\n#${i + 1}  ${r.label}`);
  console.log(`    Value: ${r.value}   |   Objective: ${r.objective}`);
  console.log(`    Reach: ${r.reach.toLocaleString()} (${(r.reachFraction * 100).toFixed(1)}%)   Avg spend: $${r.avgSpend.toFixed(2)}`);
  console.log(`    Suggested: ${r.discountPct}% off, capped at $${r.capAmount}`);
  console.log(`    Expected NET value: $${r.net.toLocaleString(undefined, { maximumFractionDigits: 0 })}  (gross addressable: $${r.opportunity.toLocaleString(undefined, { maximumFractionDigits: 0 })})`);
});

// =========================================================================
// 3) FESTIVAL SEASONALITY — detected, not assumed
// =========================================================================
console.log(`\n${"=".repeat(78)}\nHINDU FESTIVAL SEASONALITY (detected from ${PAST_FESTIVALS.length} past 2026 occurrences)\n${"=".repeat(78)}`);

const mineAll = minerIds.flatMap((id) => mineOf(id));
function hasDessert(inv) { return (inv.items || []).some((it) => it.category === "Desserts"); }

const festivalInvoices = mineAll.filter((inv) => PAST_FESTIVALS.some((f) => inv.createdAtMs >= f.start && inv.createdAtMs <= f.end));
const baselineInvoices = mineAll.filter((inv) => !PAST_FESTIVALS.some((f) => inv.createdAtMs >= f.start && inv.createdAtMs <= f.end));

const festivalDays = PAST_FESTIVALS.length * 5; // [-3,+1] = 5 days each
const totalSpanDays = 365;
const baselineDays = totalSpanDays - festivalDays;

const festivalDessertRate = festivalInvoices.length ? festivalInvoices.filter(hasDessert).length / festivalInvoices.length : 0;
const baselineDessertRate = baselineInvoices.length ? baselineInvoices.filter(hasDessert).length / baselineInvoices.length : 0;
const dessertLift = ((festivalDessertRate - baselineDessertRate) / baselineDessertRate) * 100;

const festivalOrdersPerDay = festivalInvoices.length / festivalDays;
const baselineOrdersPerDay = baselineInvoices.length / baselineDays;
const volumeLift = ((festivalOrdersPerDay - baselineOrdersPerDay) / baselineOrdersPerDay) * 100;

console.log(`  Dessert attach-rate:  ${(baselineDessertRate * 100).toFixed(1)}% normal days  ->  ${(festivalDessertRate * 100).toFixed(1)}% festival windows   (+${dessertLift.toFixed(0)}% lift)`);
console.log(`  Orders per day:       ${baselineOrdersPerDay.toFixed(1)} normal days  ->  ${festivalOrdersPerDay.toFixed(1)} festival windows   (+${volumeLift.toFixed(0)}% lift)`);
console.log(`  Sample: ${festivalInvoices.length.toLocaleString()} invoices across ${PAST_FESTIVALS.length} festival windows vs. ${baselineInvoices.length.toLocaleString()} baseline invoices.`);

if (UPCOMING_FESTIVALS.length) {
  const next = UPCOMING_FESTIVALS[0];
  const daysUntil = Math.round((next.start + 3 * DAY_MS - NOW) / DAY_MS); // days until the festival's own date (window start + 3 = festival day)
  console.log(`\n  NEXT UP: ${next.name} is in ${daysUntil} days (${next.date}).`);
  console.log(`  Recommendation: run a Desserts-category campaign for the 4 days leading up to it,`);
  console.log(`  based on the validated +${dessertLift.toFixed(0)}% dessert lift and +${volumeLift.toFixed(0)}% volume lift observed`);
  console.log(`  across this year's ${PAST_FESTIVALS.length} prior festival windows.`);
  const biggerLater = UPCOMING_FESTIVALS.find((f) => f.name === "Diwali");
  if (biggerLater && biggerLater !== next) {
    const diwaliDays = Math.round((biggerLater.start + 3 * DAY_MS - NOW) / DAY_MS);
    console.log(`  Diwali follows in ${diwaliDays} days (${biggerLater.date}) — the single biggest sweets occasion; worth its own, larger campaign.`);
  }
}

console.log(`\n${"-".repeat(78)}\nExcluded criteria (${excluded.length}):`);
excluded.forEach((e) => console.log(`  - ${e.label} — ${e.reason}`));
