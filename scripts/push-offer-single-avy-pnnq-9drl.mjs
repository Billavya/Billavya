/**
 * One-off: pushes one random Restaurant offer and one random Grocery offer
 * for a single customer, avyayaId "AVY-PNNQ-9DRL".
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

const AVYAYA_ID = "AVY-PNNQ-9DRL";
const now = Date.now();
const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
const expDate = new Date(now + THIRTY_DAYS);
const expLabel = expDate.toLocaleDateString("en-IN", { month: "short", day: "numeric", year: "numeric" });

function randPct() {
  const options = [10, 12, 15, 18, 20, 25];
  return options[Math.floor(Math.random() * options.length)];
}
function randCap(pct) {
  const options = [75, 100, 125, 150, 200];
  return options[Math.floor(Math.random() * options.length)];
}

const restaurantPct = randPct();
const restaurantCap = randCap(restaurantPct);
const groceryPct = randPct();
const groceryCap = randCap(groceryPct);

const CAMPAIGNS = [
  {
    folder: "Food",
    merchant: "Amma",
    pct: `${restaurantPct}% OFF`,
    desc: `${restaurantPct}% off your dining bill — capped at $${restaurantCap}`,
    criterion: "Random customer appreciation offer",
    campaignTier: "basic",
    capAmount: restaurantCap,
    country: "Canada",
  },
  {
    folder: "Groceries",
    merchant: "FreshMart Grocers",
    pct: `${groceryPct}% OFF`,
    desc: `${groceryPct}% off your grocery bill — capped at $${groceryCap}`,
    criterion: "Random customer appreciation offer",
    campaignTier: "basic",
    capAmount: groceryCap,
    country: "Canada",
  },
];

async function main() {
  for (const c of CAMPAIGNS) {
    const record = {
      avyayaId: AVYAYA_ID,
      country: c.country,
      folder: c.folder,
      pct: c.pct,
      merchant: c.merchant,
      desc: c.desc,
      exp: expLabel,
      campaignTier: c.campaignTier,
      criterion: c.criterion,
      capAmount: c.capAmount,
      createdAtMs: now,
      activated: true,
      activatedAtMs: now,
      redeemedAtMs: null,
      expiresAtMs: now + THIRTY_DAYS,
    };
    const ref = await addDoc(collection(db, "offers"), record);
    console.log(`✓ ${AVYAYA_ID} · ${c.folder} · ${c.merchant} · ${c.pct} · ${ref.id}`);
  }
  console.log("\nDone.");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exitCode = 1;
});
