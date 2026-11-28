/**
 * One-off: creates a test offer for each given avyayaId, scoped to Naanna Restaurant (the
 * merchant the Flex/Clover test is wired to — see scripts/find-key-owner.mjs). Matches the
 * exact shape fetchActiveOffers/lookupOffers in functions/index.js expect: avyayaId, merchant,
 * code (required for receiveInvoice's auto-redemption to consider it), pct as a number (not a
 * string — org.json's optDouble on the Flex app side needs a real JSON number).
 */
import { initializeApp } from "firebase/app";
import { getFirestore, collection, addDoc } from "firebase/firestore";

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

const MERCHANT = "Naanna Restaurant";

const testOffers = [
  { avyayaId: "AVY-EHFD-C527", pct: 15, desc: "15% off your order", code: "AVY-NAANNA-TEST-15OFF" },
  { avyayaId: "AVY-EN5L-K64H", pct: 20, desc: "20% off your order", code: "AVY-NAANNA-TEST-20OFF" },
];

async function main() {
  for (const o of testOffers) {
    const ref = await addDoc(collection(db, "offers"), {
      avyayaId: o.avyayaId,
      merchant: MERCHANT,
      code: o.code,
      pct: o.pct,
      desc: o.desc,
      capAmount: null,
      minSpend: null,
      expiresAtMs: null,
      redeemedAtMs: null,
      createdAtMs: Date.now(),
    });
    console.log(`Created offer for ${o.avyayaId}: ${o.pct}% (code ${o.code}) — doc id ${ref.id}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
