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
const DAY_NAMES = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

const snap = await getDocs(query(collection(db, "invoices"), where("merchant", "==", "Amma")));
const invoices = snap.docs.map((d) => d.data());
const byCustomer = {};
invoices.forEach((inv) => { (byCustomer[inv.avyayaId] = byCustomer[inv.avyayaId] || []).push(inv); });
Object.values(byCustomer).forEach((invs) => invs.sort((a,b) => a.createdAtMs - b.createdAtMs));

function mode(arr) {
  const counts = {};
  arr.forEach((x) => { counts[x] = (counts[x]||0)+1; });
  let best = null, bestN = -1;
  for (const k in counts) if (counts[k] > bestN) { best = k; bestN = counts[k]; }
  return best;
}

function testModeReliability(name, extractor) {
  let tested = 0, consistent = 0;
  Object.values(byCustomer).forEach((invs) => {
    if (invs.length < 8) return;
    const odds = invs.filter((_, i) => i % 2 === 1).map(extractor);
    const evens = invs.filter((_, i) => i % 2 === 0).map(extractor);
    const m1 = mode(odds), m2 = mode(evens);
    tested++;
    if (m1 === m2) consistent++;
  });
  console.log(`${name}: ${consistent}/${tested} customers (${(consistent/tested*100).toFixed(1)}%) have the SAME mode on odd vs even visits.`);
  return { tested, consistent };
}

console.log("=== Mode-reliability test: does a customer's 'most common X' on one half of their visits match the other half? ===\n");
testModeReliability("Preferred order type (Dine-in/Takeaway/Delivery)", (inv) => inv.orderType);
testModeReliability("Habitual visit day (day of week)", (inv) => new Date(inv.createdAtMs).getUTCDay());

// Baseline: what consistency rate would 3 random uniform categories produce by pure chance?
// Simulate directly for comparison.
function simulateChanceConsistency(numCategories, visitCounts) {
  let consistent = 0;
  visitCounts.forEach((n) => {
    const half = Math.ceil(n/2);
    const odds = Array.from({length: half}, () => Math.floor(Math.random()*numCategories));
    const evens = Array.from({length: n-half}, () => Math.floor(Math.random()*numCategories));
    if (mode(odds) === mode(evens)) consistent++;
  });
  return consistent / visitCounts.length;
}
const visitCounts = Object.values(byCustomer).filter(invs=>invs.length>=8).map(invs=>invs.length);
console.log(`\nChance baseline, 3 categories (order type), same visit-count distribution: ${(simulateChanceConsistency(3, visitCounts)*100).toFixed(1)}%`);
console.log(`Chance baseline, 7 categories (day of week), same visit-count distribution: ${(simulateChanceConsistency(7, visitCounts)*100).toFixed(1)}%`);
