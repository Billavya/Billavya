/**
 * One-time fix for the 10,000 Amma invoices seeded by
 * seed-amma-10k-invoices.mjs: that script mistakenly stored the measurement
 * word ("Plate", "Bowl", ...) in each item's `unit` field, colliding with the
 * app's real schema — InvoiceDetailModal.tsx renders formatINR(it.unit) and
 * it.unit * it.qty, expecting `unit` to be the PRICE PER UNIT, not a label.
 * Result: every seeded item showed "2 x $NaN" in the invoice detail sheet.
 *
 * Fixes every AMMA-SEED- invoice in place: moves the measurement word to a
 * new `unitLabel` field, and sets `unit` to the real per-unit price, derived
 * directly from each item's own already-correct `amount`/`qty` (amount/qty),
 * so the fix is self-consistent with data already on the document — no need
 * to re-look-up the menu.
 *
 * Usage: node scripts/fix-amma-item-unit-field.mjs
 */
import { initializeApp } from "firebase/app";
import { getFirestore, collection, query, where, getDocs, doc, writeBatch } from "firebase/firestore";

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

async function main() {
  console.log("Fetching Amma dummy invoices...");
  const snap = await getDocs(query(collection(db, "invoices"), where("merchant", "==", "Amma"), where("isDummy", "==", true)));
  console.log(`Found ${snap.size} invoices.`);

  let fixed = 0;
  let skipped = 0;
  let batch = writeBatch(db);
  let batchN = 0;

  for (const docSnap of snap.docs) {
    const data = docSnap.data();
    if (!Array.isArray(data.items) || data.items.length === 0) {
      skipped++;
      continue;
    }
    // Already fixed (unit already numeric)? Skip — safe to re-run.
    if (typeof data.items[0].unit === "number") {
      skipped++;
      continue;
    }
    const fixedItems = data.items.map((it) => {
      const qty = it.qty || 1;
      const amount = typeof it.amount === "number" ? it.amount : 0;
      const price = Math.round((amount / qty) * 100) / 100;
      return { ...it, unitLabel: it.unit, unit: price };
    });
    batch.update(doc(db, "invoices", docSnap.id), { items: fixedItems });
    fixed++;
    batchN++;
    if (batchN >= 450) {
      await batch.commit();
      batch = writeBatch(db);
      batchN = 0;
      console.log(`  ${fixed} fixed so far...`);
    }
  }
  if (batchN > 0) await batch.commit();

  console.log(`Done — ${fixed} invoices fixed, ${skipped} skipped (already correct or no items).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
