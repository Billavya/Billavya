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

// ---- Step 1: day-of-week revenue/volume curve ----
const DAY_NAMES = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const byDay = Array.from({length:7}, () => ({count:0, revenue:0}));
invoices.forEach((inv) => {
  const d = new Date(inv.createdAtMs).getUTCDay();
  byDay[d].count++;
  byDay[d].revenue += inv.total || 0;
});
console.log("\n=== Day-of-week curve ===");
const avgCount = invoices.length / 7;
byDay.forEach((d, i) => {
  const pctVsAvg = ((d.count - avgCount) / avgCount * 100).toFixed(1);
  console.log(`  ${DAY_NAMES[i].padEnd(10)} ${String(d.count).padStart(6)} orders  $${d.revenue.toFixed(0).padStart(8)} revenue  (${pctVsAvg >= 0 ? "+" : ""}${pctVsAvg}% vs avg)`);
});

// ---- Step 2: hour-of-day distribution ----
const byHour = Array.from({length:24}, () => 0);
invoices.forEach((inv) => { byHour[new Date(inv.createdAtMs).getUTCHours()]++; });
console.log("\n=== Hour-of-day distribution (top 5 and bottom 5) ===");
const hourRanked = byHour.map((c,h)=>({h,c})).sort((a,b)=>b.c-a.c);
console.log("Busiest:", hourRanked.slice(0,5).map(x=>`${x.h}:00 (${x.c})`).join(", "));
console.log("Quietest:", hourRanked.slice(-5).map(x=>`${x.h}:00 (${x.c})`).join(", "));
