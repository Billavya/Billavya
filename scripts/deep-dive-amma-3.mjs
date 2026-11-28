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

const snap = await getDocs(query(collection(db, "invoices"), where("merchant", "==", "Amma")));
const invoices = snap.docs.map((d) => d.data());

function hasCat(inv, cat) { return (inv.items || []).some((it) => it.category === cat); }

const byCustomer = {};
invoices.forEach((inv) => { (byCustomer[inv.avyayaId] = byCustomer[inv.avyayaId] || []).push(inv); });
Object.values(byCustomer).forEach((invs) => invs.sort((a,b) => a.createdAtMs - b.createdAtMs));

// Split-half reliability: does a customer's drink-attach rate on their FIRST
// half of visits predict their rate on their SECOND half? If this is a real,
// stable per-customer trait, early and late rates should correlate. If it's
// just binomial noise around a flat population rate, correlation ~ 0.
const pairs = [];
Object.values(byCustomer).forEach((invs) => {
  if (invs.length < 8) return; // need enough in each half to be meaningful
  const mid = Math.floor(invs.length / 2);
  const first = invs.slice(0, mid);
  const second = invs.slice(mid);
  const r1 = first.filter((i) => hasCat(i, "Drinks")).length / first.length;
  const r2 = second.filter((i) => hasCat(i, "Drinks")).length / second.length;
  pairs.push([r1, r2]);
});
console.log(`Customers with 8+ visits (split-half testable): ${pairs.length}`);

function pearson(pairs) {
  const n = pairs.length;
  const mean1 = pairs.reduce((s,p)=>s+p[0],0)/n;
  const mean2 = pairs.reduce((s,p)=>s+p[1],0)/n;
  let cov=0, var1=0, var2=0;
  pairs.forEach(([a,b]) => { cov += (a-mean1)*(b-mean2); var1 += (a-mean1)**2; var2 += (b-mean2)**2; });
  return cov / Math.sqrt(var1*var2);
}
const r = pearson(pairs);
console.log(`Pearson correlation between first-half and second-half drink-attach rate: r = ${r.toFixed(3)}`);
console.log(r > 0.25 ? "-> Meaningful: this looks like a real, stable per-customer trait." : "-> Weak/near-zero: this is consistent with binomial sampling noise, not a stable trait.");

// Also check: what fraction of the population-level spread is "explained"
// by pure binomial noise, via a quick simulation under the null (p=0.5 for everyone).
function simulateNullSpread(ns) {
  const rates = ns.map((n) => {
    let hits = 0;
    for (let i=0;i<n;i++) if (Math.random() < 0.5) hits++;
    return hits/n;
  });
  const mean = rates.reduce((s,r)=>s+r,0)/rates.length;
  const variance = rates.reduce((s,r)=>s+(r-mean)**2,0)/rates.length;
  return variance;
}
const ns = Object.values(byCustomer).filter(invs=>invs.length>=5).map(invs=>invs.length);
const nullVar = simulateNullSpread(ns);
const observedRates = Object.values(byCustomer).filter(invs=>invs.length>=5).map(invs => invs.filter(i=>hasCat(i,"Drinks")).length/invs.length);
const obsMean = observedRates.reduce((s,r)=>s+r,0)/observedRates.length;
const obsVar = observedRates.reduce((s,r)=>s+(r-obsMean)**2,0)/observedRates.length;
console.log(`\nObserved variance in per-customer attach rate: ${obsVar.toFixed(4)}`);
console.log(`Expected variance under pure chance (p=0.5 for everyone, same visit counts): ${nullVar.toFixed(4)}`);
console.log(`Ratio (observed/expected): ${(obsVar/nullVar).toFixed(2)}x  ${obsVar/nullVar < 1.3 ? "(close to 1 = no real per-customer signal beyond sample-size noise)" : "(notably above 1 = real heterogeneity beyond noise)"}`);
