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
console.log("Total Amma invoices:", invoices.length);

function hasCat(inv, cat) { return (inv.items || []).some((it) => it.category === cat); }
function anchorCat(inv) {
  const cats = (inv.items || []).map((it) => it.category);
  if (cats.includes("Breakfast")) return "Breakfast";
  if (cats.includes("Main Course")) return "Main Course";
  if (cats.includes("Starters")) return "Starters";
  return "Other";
}

console.log("\n=== Attach rate by anchor category ===");
const anchors = ["Breakfast", "Main Course", "Starters"];
anchors.forEach((anchor) => {
  const subset = invoices.filter((inv) => anchorCat(inv) === anchor);
  const drinkRate = subset.filter((inv) => hasCat(inv, "Drinks")).length / subset.length;
  const dessertRate = subset.filter((inv) => hasCat(inv, "Desserts")).length / subset.length;
  const avgTotal = subset.reduce((s, i) => s + (i.total || 0), 0) / subset.length;
  console.log(`  ${anchor.padEnd(14)} n=${String(subset.length).padStart(6)}  drink-attach ${(drinkRate*100).toFixed(1)}%  dessert-attach ${(dessertRate*100).toFixed(1)}%  avg $${avgTotal.toFixed(2)}`);
});

console.log("\n=== Per-customer drink-attach-rate distribution (are some customers systematically low-attach?) ===");
const byCustomer = {};
invoices.forEach((inv) => { (byCustomer[inv.avyayaId] = byCustomer[inv.avyayaId] || []).push(inv); });
const customerAttachRates = Object.entries(byCustomer)
  .filter(([id, invs]) => invs.length >= 5)
  .map(([id, invs]) => ({ id, n: invs.length, drinkRate: invs.filter((i) => hasCat(i, "Drinks")).length / invs.length }));
customerAttachRates.sort((a, b) => a.drinkRate - b.drinkRate);
const bottomDecile = customerAttachRates.slice(0, Math.ceil(customerAttachRates.length * 0.1));
const overallRate = customerAttachRates.reduce((s, c) => s + c.drinkRate, 0) / customerAttachRates.length;
console.log(`  ${customerAttachRates.length} customers with 5+ visits, overall avg drink-attach ${(overallRate*100).toFixed(1)}%`);
console.log(`  Bottom 10% by drink-attach (${bottomDecile.length} customers): avg rate ${(bottomDecile.reduce((s,c)=>s+c.drinkRate,0)/bottomDecile.length*100).toFixed(1)}%`);
console.log(`  Top 10% by drink-attach: avg rate ${(customerAttachRates.slice(-Math.ceil(customerAttachRates.length*0.1)).reduce((s,c)=>s+c.drinkRate,0)/Math.ceil(customerAttachRates.length*0.1)*100).toFixed(1)}%`);

// histogram to see if it's a real bimodal/skewed distribution or just binomial noise around the mean
const buckets = Array(11).fill(0);
customerAttachRates.forEach((c) => { buckets[Math.min(10, Math.floor(c.drinkRate * 10))]++; });
console.log("  Distribution (0-10% ... 90-100%):", buckets.join(", "));
