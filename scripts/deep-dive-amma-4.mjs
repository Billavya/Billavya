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
const DAY_MS = 86400000;

const snap = await getDocs(query(collection(db, "invoices"), where("merchant", "==", "Amma")));
const invoices = snap.docs.map((d) => d.data());
const byCustomer = {};
invoices.forEach((inv) => { (byCustomer[inv.avyayaId] = byCustomer[inv.avyayaId] || []).push(inv); });
Object.values(byCustomer).forEach((invs) => invs.sort((a,b) => a.createdAtMs - b.createdAtMs));

function avgGap(invs) {
  if (invs.length < 2) return null;
  let total = 0;
  for (let i=1;i<invs.length;i++) total += invs[i].createdAtMs - invs[i-1].createdAtMs;
  return total / (invs.length - 1);
}

// Split-half test for the "early-decline" criterion: does a customer whose
// SECOND-half gap > first-half gap (by 1.2x, the real evaluate() threshold)
// in one random split continue to show the same pattern in an independent
// re-split? If it's a real trend, yes. If it's noise, no better than a coin flip.
let flagged = 0, consistent = 0, tested = 0;
Object.values(byCustomer).forEach((invs) => {
  if (invs.length < 8) return;
  const mid = Math.floor(invs.length / 2);
  const firstGap = avgGap(invs.slice(0, mid + 1));
  const secondGap = avgGap(invs.slice(mid));
  if (!firstGap || !secondGap) return;
  const flaggedAsSlowdown = secondGap > firstGap * 1.2;
  // independent re-split: odd-indexed vs even-indexed invoices instead of first/second half
  const odds = invs.filter((_, i) => i % 2 === 1);
  const evens = invs.filter((_, i) => i % 2 === 0);
  const oddGap = avgGap(odds), evenGap = avgGap(evens);
  if (!oddGap || !evenGap) return;
  const flaggedInResplit = oddGap > evenGap * 1.2; // same direction test on a different split
  tested++;
  if (flaggedAsSlowdown) {
    flagged++;
    if (flaggedInResplit) consistent++;
  }
});
console.log(`Customers tested: ${tested}`);
console.log(`Flagged as "mild slowdown" by the real evaluate() logic on a first/second-half split: ${flagged} (${(flagged/tested*100).toFixed(1)}%)`);
console.log(`Of those, also flagged as slowing down on an INDEPENDENT odd/even split: ${consistent} (${(consistent/flagged*100).toFixed(1)}% of the flagged group)`);
console.log(`If this were a real trend, that consistency rate should be high (>70-80%). If it's noise, it should be close to whatever fraction of ALL customers get flagged on any random split (~${(flagged/tested*100).toFixed(0)}%, since odd/even is just another random split).`);
