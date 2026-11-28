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
const MERCHANT_NAME = "Amma", COUNTRY = "Canada", CATEGORY = "Food";

const html = fs.readFileSync(new URL("../merchant-portal/index.html", import.meta.url), "utf8");
let engineSrc = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const start = engineSrc.indexOf("var AMOUNT_MAGNITUDES");
const end = engineSrc.indexOf("async function pushOffers");
engineSrc = engineSrc.slice(start, end);
const engineModule = { exports: {} };
const engineFn = new Function("module", "window", "document",
  engineSrc + "\nmodule.exports = { CRITERIA_DATA, tierCriteria, evaluateCriterion, buildCustomerIndex };");
const fakeDoc = { getElementById: () => ({ addEventListener(){}, classList:{toggle(){},add(){},remove(){}}, style:{} }), querySelectorAll: () => [], createElement: () => ({ addEventListener(){}, style:{}, classList:{add(){}} }) };
engineFn(engineModule, {}, fakeDoc);
const { CRITERIA_DATA, tierCriteria, evaluateCriterion, buildCustomerIndex } = engineModule.exports;

const invSnap = await getDocs(query(collection(db, "invoices"), where("country","==",COUNTRY), where("folder","==",CATEGORY)));
const allInvoices = invSnap.docs.map((d) => d.data());
const profSnap = await getDocs(collection(db, "profiles"));
const profilesByAvyayaId = {};
profSnap.docs.forEach((d) => { const p = d.data(); if (p.avyayaId) profilesByAvyayaId[p.avyayaId] = p; });
const byCustomer = buildCustomerIndex(allInvoices);
const allIds = Object.keys(byCustomer);
function mineOf(id) { return byCustomer[id].filter((i) => i.merchant === MERCHANT_NAME); }

function matchedIdsFor(label, value) {
  const c = tierCriteria(CRITERIA_DATA[CATEGORY], "premium").find((x) => x.label === label);
  const matched = [];
  for (const id of allIds) {
    const scope = { all: byCustomer[id], mine: mineOf(id) };
    if (evaluateCriterion(c, value, scope, profilesByAvyayaId[id], null) === true) matched.push(id);
  }
  return matched;
}

const existing = JSON.parse(fs.readFileSync("/private/tmp/claude-501/-Users-ksphanindra/d23b7352-0b3f-4d0a-8fa4-4752e01ccdb3/scratchpad/criteria-matches.json", "utf8"));
const newSets = {
  rec0: existing.rec0,
  rec1: existing.rec1,
  rec2: matchedIdsFor("Reach your top spenders by lifetime value", null), // placeholder, overwritten below
  rec3: matchedIdsFor("Reach customers overdue for their usual visit", "7 days overdue"),
  rec4: matchedIdsFor("Reach customers who spent more than ___ dining in the last month", 500),
  rec5: matchedIdsFor("Basket-gap cross-sell — regulars who've never ordered", "Breakfast"),
  rec6: matchedIdsFor("Reach customers with a birthday or anniversary", "This week"),
};
// LTV needs the real percentile logic, not evaluateCriterion (null handled specially)
const totals = allIds
  .map((id) => ({ id, lifetime: mineOf(id).reduce((s, i) => s + (i.total||0), 0) }))
  .filter((t) => t.lifetime > 0)
  .sort((a,b) => b.lifetime - a.lifetime);
const cutoff = Math.max(1, Math.ceil(totals.length * 0.25));
newSets.rec2 = totals.slice(0, cutoff).map((t) => t.id);
newSets.festival = existing.rec0;

for (const [k,v] of Object.entries(newSets)) console.error(k, v.length);
fs.writeFileSync("/private/tmp/claude-501/-Users-ksphanindra/d23b7352-0b3f-4d0a-8fa4-4752e01ccdb3/scratchpad/criteria-matches-v3.json", JSON.stringify(newSets));
