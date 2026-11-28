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

function hasAddon(inv) { return (inv.items||[]).some((it) => it.category === "Drinks" || it.category === "Desserts"); }
function addonRate(invs) { return invs.length ? invs.filter(hasAddon).length / invs.length : 0; }

const now = Date.now();
let tested = 0, flaggedNow = 0, consistentOnResplit = 0;
Object.values(byCustomer).forEach((invs) => {
  if (invs.length < 8) return;
  const since = now - 60 * DAY_MS;
  const recentVisits = invs.filter((i) => i.createdAtMs >= since);
  if (recentVisits.length < 2) return;
  const recentRate = addonRate(recentVisits);
  const lifetimeRate = addonRate(invs);
  if (lifetimeRate === 0) return;
  const flagged = recentRate < lifetimeRate * 0.67;
  tested++;
  if (flagged) {
    flaggedNow++;
    // independent re-check: same "recent 60 days vs lifetime" logic, but
    // comparing an EARLIER 60-day window (60-120 days ago) instead — if the
    // gap is a real, currently-developing trend (not a seasonal echo or
    // noise), a customer flagged now should NOT have been equally flagged
    // in an unrelated older window.
    const olderSince = now - 120 * DAY_MS, olderUntil = now - 60 * DAY_MS;
    const olderVisits = invs.filter((i) => i.createdAtMs >= olderSince && i.createdAtMs < olderUntil);
    if (olderVisits.length < 2) return;
    const olderRate = addonRate(olderVisits);
    const alsoFlaggedThen = olderRate < lifetimeRate * 0.67;
    if (!alsoFlaggedThen) consistentOnResplit++; // good: distinct from an older, unrelated window
  }
});
console.log(`Tested: ${tested}, flagged as "attach-rate gap" right now: ${flaggedNow} (${(flaggedNow/tested*100).toFixed(1)}%)`);
console.log(`Of those, were NOT also flagged 60-120 days ago (i.e. this looks like a NEW, recent dip rather than a permanent low-attach customer): ${consistentOnResplit}/${flaggedNow} (${(consistentOnResplit/flaggedNow*100).toFixed(1)}%)`);
