/**
 * Exports the actual matched-customer-ID set for each of the 8 ranked
 * recommendations (plus the Festival option's underlying audience) from
 * scripts/recommend-campaign-amma-v2.mjs's top results, so the demo can
 * compute REAL deduplication when a merchant selects more than one —
 * a customer who matches multiple selected campaigns should only receive
 * one offer, not one per campaign.
 *
 * Usage: node scripts/export-criteria-matches-amma.mjs > /tmp/criteria-matches.json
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

const html = fs.readFileSync(new URL("../merchant-portal/index.html", import.meta.url), "utf8");
let engineSrc = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const start = engineSrc.indexOf("var AMOUNT_MAGNITUDES");
const end = engineSrc.indexOf("async function pushOffers");
engineSrc = engineSrc.slice(start, end);
const engineModule = { exports: {} };
const engineFn = new Function(
  "module", "window", "document",
  engineSrc + "\nmodule.exports = { CRITERIA_DATA, tierCriteria, evaluateCriterion, buildCustomerIndex, totalSpend, monthsAgoMs };"
);
const fakeDoc = { getElementById: () => ({ addEventListener() {}, classList: { toggle() {}, add() {}, remove() {} }, style: {} }), querySelectorAll: () => [], createElement: () => ({ addEventListener() {}, style: {}, classList: { add() {} } }) };
engineFn(engineModule, {}, fakeDoc);
const { CRITERIA_DATA, tierCriteria, evaluateCriterion, buildCustomerIndex, totalSpend, monthsAgoMs } = engineModule.exports;

const invSnap = await getDocs(query(collection(db, "invoices"), where("country", "==", COUNTRY), where("folder", "==", CATEGORY)));
const allInvoices = invSnap.docs.map((d) => d.data());
const profSnap = await getDocs(collection(db, "profiles"));
const profilesByAvyayaId = {};
profSnap.docs.forEach((d) => { const p = d.data(); if (p.avyayaId) profilesByAvyayaId[p.avyayaId] = p; });

const byCustomer = buildCustomerIndex(allInvoices);
const allIds = Object.keys(byCustomer);
function mineOf(id) { return byCustomer[id].filter((i) => i.merchant === MERCHANT_NAME); }

function matchedIdsFor(label, value) {
  const all = tierCriteria(CRITERIA_DATA[CATEGORY], "premium");
  const c = all.find((x) => x.label === label);
  const matched = [];
  for (const id of allIds) {
    const scope = { all: byCustomer[id], mine: mineOf(id) };
    if (c.label === "Reach your top spenders by lifetime value") continue; // handled separately below
    if (evaluateCriterion(c, value, scope, profilesByAvyayaId[id], null) === true) matched.push(id);
  }
  return matched;
}

function topSpendersIds(pct) {
  const totals = allIds
    .map((id) => ({ id, lifetime: mineOf(id).reduce((s, i) => s + (i.total || 0), 0) }))
    .filter((t) => t.lifetime > 0)
    .sort((a, b) => b.lifetime - a.lifetime);
  const cutoff = Math.max(1, Math.ceil(totals.length * (pct / 100)));
  return totals.slice(0, cutoff).map((t) => t.id);
}

const sets = {
  rec0: matchedIdsFor("Reach customers who dined at my restaurant in the last ___ months", "1 month"),
  rec1: matchedIdsFor("Target customers who haven't ordered in the last ___ days", 7),
  rec2: matchedIdsFor("Early-decline frequency targeting", "Mild slowdown"),
  rec3: matchedIdsFor("Reach customers by preferred order type", "Delivery"),
  rec4: topSpendersIds(25),
  rec5: matchedIdsFor("Reach customers overdue for their usual visit", "7 days overdue"),
  rec6: matchedIdsFor("Dry-order combo upsell — last order had no drink or dessert", "Last visit"),
  rec7: matchedIdsFor("Habitual-day nudge — target their usual visit day", "Sunday"),
};
sets.festival = sets.rec0; // same underlying audience as "dined in the last month"

for (const [k, v] of Object.entries(sets)) console.error(k, v.length);
process.stdout.write(JSON.stringify(sets));
