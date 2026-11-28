/**
 * Read-only: lists every merchant doc's businessName/userId/email and whether
 * it already has an apiKey set — never prints the key itself (rotating is a
 * separate, deliberate step), just which merchant to target next.
 */
import { initializeApp } from "firebase/app";
import { getFirestore, collection, getDocs } from "firebase/firestore";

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
  const snap = await getDocs(collection(db, "merchants"));
  console.log(`${snap.size} merchant doc(s):\n`);
  snap.docs.forEach((d) => {
    const m = d.data();
    console.log(
      `- ${m.businessName || "(no businessName)"} | userId: ${m.userId || "—"} | email: ${m.email || "—"} | country: ${m.country || "—"} | apiKey set: ${m.apiKey ? "yes" : "no"} | doc id: ${d.id}`
    );
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
