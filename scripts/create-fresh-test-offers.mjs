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
const stamp = Date.now();

const testOffers = [
  { avyayaId: "AVY-2ZK4-HNRP", pct: 10, desc: "10% off your order", code: `AVY-NAANNA-TEST-10OFF-${stamp}` },
  { avyayaId: "AVY-EHFD-C527", pct: 15, desc: "15% off your order", code: `AVY-NAANNA-TEST-15OFF-${stamp}` },
  { avyayaId: "AVY-EN5L-K64H", pct: 20, desc: "20% off your order", code: `AVY-NAANNA-TEST-20OFF-${stamp}` },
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
