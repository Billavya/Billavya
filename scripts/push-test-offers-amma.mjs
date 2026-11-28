/**
 * Pushes two real test offers from Amma to specific Avyaya IDs, so the new
 * "Get Directions" button (see OfferDetailModal.tsx) can be checked against
 * a real pushed offer in the app — not synthetic seed data.
 *
 * Usage: node scripts/push-test-offers-amma.mjs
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

const MERCHANT_NAME = "Amma";
const MERCHANT_ADDRESS = "123 Placeholder Street, Toronto, ON M1A 1A1";
const LOCATION_MAP_URL = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(MERCHANT_ADDRESS)}`;

const TARGETS = ["AVY-EHFD-C527", "AVY-EN5L-K64H"];

async function main() {
  const now = Date.now();
  const THIRTY_DAYS_MS = 30 * 86400000;

  for (const avyayaId of TARGETS) {
    const offer = {
      avyayaId,
      country: "Canada",
      folder: "Food",
      pct: "20% OFF",
      merchant: MERCHANT_NAME,
      merchantAddress: MERCHANT_ADDRESS,
      locationMapUrl: LOCATION_MAP_URL,
      desc: "20% off your next visit — dine in or takeout.",
      exp: "Ends " + new Date(now + THIRTY_DAYS_MS).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      campaignTier: "basic",
      criterion: "Test offer — pushed manually to verify the Get Directions button.",
      capAmount: 15,
      createdAtMs: now,
      activated: true,
      activatedAtMs: now,
      expiresAtMs: now + THIRTY_DAYS_MS,
    };
    const ref = await addDoc(collection(db, "offers"), offer);
    console.log(`Pushed offer ${ref.id} -> ${avyayaId}`);
  }
  console.log("Done.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
