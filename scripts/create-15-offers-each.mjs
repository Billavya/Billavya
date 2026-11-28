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
const IDS = ["AVY-2ZK4-HNRP", "AVY-EHFD-C527", "AVY-EN5L-K64H"];
const stamp = Date.now();

const OFFER_TEMPLATES = [
  { pct: 5, desc: "5% off your order" },
  { pct: 8, desc: "8% off, any time" },
  { pct: 10, desc: "10% off your order" },
  { pct: 12, desc: "12% off dine-in" },
  { pct: 15, desc: "15% off your order" },
  { pct: 15, desc: "15% off desserts" },
  { pct: 18, desc: "18% off for returning customers" },
  { pct: 20, desc: "20% off your order" },
  { pct: 20, desc: "20% off starters" },
  { pct: 22, desc: "22% off weekday lunch" },
  { pct: 25, desc: "25% off your order" },
  { pct: 25, desc: "25% off combos" },
  { pct: 28, desc: "28% off for birthdays & anniversaries" },
  { pct: 30, desc: "30% off your order" },
  { pct: 35, desc: "35% off — top spender reward" },
];

async function main() {
  for (const avyayaId of IDS) {
    for (let i = 0; i < OFFER_TEMPLATES.length; i++) {
      const t = OFFER_TEMPLATES[i];
      const code = `AVY-NAANNA-${t.pct}OFF-${i + 1}-${stamp}`;
      const ref = await addDoc(collection(db, "offers"), {
        avyayaId,
        merchant: MERCHANT,
        code,
        pct: t.pct,
        desc: t.desc,
        capAmount: null,
        minSpend: null,
        expiresAtMs: null,
        redeemedAtMs: null,
        createdAtMs: Date.now(),
        country: "Canada",
        folder: "Food",
      });
      console.log(`${avyayaId}: ${t.pct}% "${t.desc}" -> ${ref.id}`);
    }
  }
  console.log(`\nDone — ${IDS.length * OFFER_TEMPLATES.length} offers created across ${IDS.length} IDs.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
