/**
 * One-time fix for the "Spotlight" sponsored banner being unclickable in the
 * live app (reported by a real user via screenshot — "Pacific Grill House"
 * Food banner didn't respond to taps).
 *
 * Root cause: functions/index.js's SPOTLIGHT_DAYPART_POOLS + the write inside
 * refreshSpotlightSponsors() were updated locally to include
 * merchantAddress/locationMapUrl (so FolderDetailScreen.tsx's Pressable has
 * something to open — it no-ops when `locationMapUrl` is falsy), but that
 * updated functions/index.js was never deployed to Firebase. The scheduled
 * Cloud Function has been writing today's (and every prior day's)
 * spotlightSponsors/{country}_Food_{window} documents WITHOUT those two
 * fields the whole time.
 *
 * This script patches today's 4 already-live daypart documents in place
 * (reading each doc's current `merchantName` — already correct — and
 * looking up its address from the same pool data, rather than
 * recomputing which merchant "should" be picked, so there's zero risk of a
 * day-of-year/timezone mismatch producing a different merchant than what's
 * actually showing). It does NOT replace the need to deploy the fixed
 * functions/index.js — that's still required so tomorrow's scheduled run
 * writes these fields itself; see the deploy step after running this.
 *
 * Usage: node scripts/fix-spotlight-missing-location.mjs
 */
import { initializeApp } from "firebase/app";
import { getFirestore, doc, getDoc, updateDoc } from "firebase/firestore";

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

function spotlightMapsUrl(address) {
  return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(address);
}

// Mirrors functions/index.js's (locally-fixed, not-yet-deployed) SPOTLIGHT_DAYPART_POOLS.
const ADDRESS_BY_MERCHANT = {
  "Spice Junction": "14 Brigade Road, Bengaluru, Karnataka 560025",
  "Coastal Curry House": "88 Linking Road, Bandra West, Mumbai, Maharashtra 400050",
  "Punjabi Tadka": "21 Connaught Place, New Delhi, Delhi 110001",
  "Maple Leaf Bistro": "245 Queen Street West, Toronto, ON M5V 1Z4",
  "Rocky Mountain Diner": "830 17th Avenue SW, Calgary, AB T2T 0A1",
  "Vikasitam": "460 Columbia St W, Waterloo, Ontario, N2T 0C7",
  "Pacific Grill House": "1038 Robson Street, Vancouver, BC V6E 1A8",
  "Amma": "123 Placeholder Street, Toronto, ON M1A 1A1",
};

const DOC_IDS = ["India_Food_lunch", "India_Food_dinner", "Canada_Food_lunch", "Canada_Food_dinner"];

for (const id of DOC_IDS) {
  const ref = doc(db, "spotlightSponsors", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    console.log(id, "-> no live document, skipping");
    continue;
  }
  const data = snap.data();
  const address = ADDRESS_BY_MERCHANT[data.merchantName];
  if (!address) {
    console.log(id, "->", data.merchantName, "- no known address, skipping");
    continue;
  }
  const locationMapUrl = spotlightMapsUrl(address);
  const alreadyFixed = data.merchantAddress === address && data.locationMapUrl === locationMapUrl;
  if (alreadyFixed) {
    console.log(id, "->", data.merchantName, "- already has address, no change needed");
    continue;
  }
  await updateDoc(ref, { merchantAddress: address, locationMapUrl });
  console.log(id, "->", data.merchantName, "- patched with address:", address);
}

console.log("\nDone. Remember: functions/index.js still needs `firebase deploy --only functions:refreshSpotlightSponsors` so tomorrow's scheduled run writes these fields itself.");
