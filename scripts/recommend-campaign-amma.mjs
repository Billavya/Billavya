/**
 * Data-driven campaign recommendation engine — analyzes a merchant's real
 * invoice/line-item history and scores every real CRITERIA_DATA criterion
 * (same engine merchant-portal/index.html uses to evaluate and match
 * customers) by how much it's actually worth running for THIS merchant,
 * instead of asking the merchant to guess from a menu.
 *
 * Scoring, per criterion:
 *   1. For each of the criterion's possible values (e.g. "7/15/30/60/90
 *      days"), find which real customers currently match it, using the
 *      exact same `evaluate()` function the live campaign builder calls.
 *   2. "Reach" = how many customers match. "Opportunity" = the sum of
 *      those customers' own spend AT THIS MERCHANT over the last 3 months
 *      — their recoverable/addressable revenue, not hypothetical.
 *   3. Pick whichever value maximizes opportunity while reach clears a
 *      noise floor (so a value matching 2 people out of 10,000 never wins
 *      just because those 2 happen to be big spenders).
 *   4. Criteria with zero scoreable customers (not enough matches at any
 *      value), or whose evaluate() is architecturally unsupported (returns
 *      null — e.g. abandoned-cart/referral, which aren't trackable against
 *      this seeded dataset), are excluded and reported separately.
 *   5. Suggested discount% and cap are derived too: narrower/more selective
 *      segments can sustain a deeper discount (the total payout is
 *      naturally capped by how few people qualify); cap is sized off the
 *      matched group's own average spend, not a flat guess.
 *
 * Reads the real criteria/evaluate logic directly out of
 * merchant-portal/index.html (same extraction pattern used by this
 * project's test harnesses all session) so there is zero risk of this
 * script's scoring drifting from what a real campaign would actually match.
 *
 * Usage: node scripts/recommend-campaign-amma.mjs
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

// ---- extract the real engine (CRITERIA_DATA, evaluate*, helpers) out of
// the live merchant-portal file, exactly like this session's test harnesses ----
const html = fs.readFileSync(new URL("../merchant-portal/index.html", import.meta.url), "utf8");
let engineSrc = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const start = engineSrc.indexOf("var AMOUNT_MAGNITUDES");
const end = engineSrc.indexOf("async function pushOffers");
engineSrc = engineSrc.slice(start, end);

const engineModule = { exports: {} };
const engineFn = new Function(
  "module",
  "window",
  "document",
  engineSrc + "\nmodule.exports = { CRITERIA_DATA, tierCriteria, evaluateCriterion, buildCustomerIndex, totalSpend, monthsAgoMs, daysAgoMs, DAY_MS };"
);
const fakeDoc = { getElementById: () => ({ addEventListener() {}, classList: { toggle() {}, add() {}, remove() {} }, style: {} }), querySelectorAll: () => [], createElement: () => ({ addEventListener() {}, style: {}, classList: { add() {} } }) };
engineFn(engineModule, {}, fakeDoc);
const { CRITERIA_DATA, tierCriteria, evaluateCriterion, buildCustomerIndex, totalSpend, monthsAgoMs, DAY_MS } = engineModule.exports;

// ---- pull real data: every Food/Canada invoice (same scope a real Amma
// campaign query would use) + every profile (for the birthday criterion) ----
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
const minersIds = allIds.filter((id) => mineOf(id).length > 0);
console.log(`  ${allIds.length.toLocaleString()} distinct customers in this category/country, ${minersIds.length.toLocaleString()} have visited ${MERCHANT_NAME}.\n`);

const MIN_REACH = Math.max(5, Math.round(allIds.length * 0.01)); // noise floor: ignore matches too small to mean anything
// Ceiling, not just a floor: a criterion matching 95% of customers isn't a
// targeted campaign, it's a blanket discount wearing a targeting costume —
// found this the hard way on the first run, where several criteria all
// matched ~99.8% of customers (this synthetic dataset scatters 10k orders
// across a small fixed customer pool, so "has this person EVER ordered X"
// saturates near-universally; only recency-windowed criteria actually
// differentiate). Excluding those keeps the ranking honest.
const MAX_REACH_FRACTION = 0.75;

// Excluded by design: pure-geography (not data-driven) and architecturally
// unsupported (evaluate() always returns null for this seeded dataset).
const EXCLUDE_LABELS = new Set([
  "Reach diners in radius",
  "Reach customers who started an order or reservation but didn't complete it in the last",
  "Reach customers who referred a friend",
]);
const LTV_LABEL = "Reach your top spenders by lifetime value";

const allCriteria = tierCriteria(CRITERIA_DATA[CATEGORY], "premium");
const results = [];
const excluded = [];

for (const c of allCriteria) {
  if (EXCLUDE_LABELS.has(c.label)) { excluded.push({ label: c.label, reason: "not data-driven / not trackable" }); continue; }

  if (c.label === LTV_LABEL) {
    const totals = minersIds
      .map((id) => ({ id, total3mo: totalSpend(mineOf(id), monthsAgoMs(3)), lifetime: mineOf(id).reduce((s, i) => s + (i.total || 0), 0) }))
      .filter((t) => t.lifetime > 0)
      .sort((a, b) => b.lifetime - a.lifetime);
    for (const pct of [5, 10, 20, 25]) {
      const cutoff = Math.max(1, Math.ceil(totals.length * (pct / 100)));
      const top = totals.slice(0, cutoff);
      const reach = top.length;
      const opportunity = top.reduce((s, t) => s + t.total3mo, 0);
      if (reach < MIN_REACH) continue;
      results.push({ label: c.label, objective: c.objective, value: "Top " + pct + "%", reach, opportunity, avgSpend: opportunity / reach });
    }
    continue;
  }

  const candidateValues = c.options || c.amounts;
  let best = null;
  for (const value of candidateValues) {
    const matched = [];
    for (const id of allIds) {
      const scope = { all: byCustomer[id], mine: mineOf(id) };
      const profile = profilesByAvyayaId[id];
      const r = evaluateCriterion(c, value, scope, profile, null);
      if (r === true) matched.push(id);
    }
    if (matched.length < MIN_REACH || matched.length > allIds.length * MAX_REACH_FRACTION) continue;
    const opportunity = matched.reduce((s, id) => s + totalSpend(mineOf(id), monthsAgoMs(3)), 0);
    if (!best || opportunity > best.opportunity) best = { value, reach: matched.length, opportunity, avgSpend: opportunity / matched.length };
  }
  if (best) results.push({ label: c.label, objective: c.objective, ...best });
  else excluded.push({ label: c.label, reason: "no value lands between the " + MIN_REACH + "-customer floor and the " + Math.round(MAX_REACH_FRACTION * 100) + "% ceiling" });
}

results.sort((a, b) => b.opportunity - a.opportunity);

function suggestDiscountPct(reachFraction) {
  if (reachFraction < 0.1) return 20;
  if (reachFraction < 0.3) return 15;
  return 10;
}
function roundToNice(n) { return Math.max(10, Math.round(n / 5) * 5); }

console.log("=".repeat(78));
console.log(`TOP RECOMMENDED CAMPAIGNS FOR ${MERCHANT_NAME} (ranked by 3-month addressable revenue)`);
console.log("=".repeat(78));
results.slice(0, 8).forEach((r, i) => {
  const reachFraction = r.reach / allIds.length;
  const pct = suggestDiscountPct(reachFraction);
  const cap = roundToNice(r.avgSpend * 1.5);
  console.log(`\n#${i + 1}  ${r.label}`);
  console.log(`    Value: ${r.value}   |   Objective: ${r.objective}`);
  console.log(`    Reach: ${r.reach.toLocaleString()} customers (${(reachFraction * 100).toFixed(1)}% of the category's customer base)`);
  console.log(`    3-month addressable revenue: $${r.opportunity.toLocaleString(undefined, { maximumFractionDigits: 0 })}  (avg $${r.avgSpend.toFixed(2)}/customer)`);
  console.log(`    Suggested: ${pct}% off, capped at $${cap}`);
});

console.log(`\n${"-".repeat(78)}\nExcluded (${excluded.length}):`);
excluded.forEach((e) => console.log(`  - ${e.label} — ${e.reason}`));
