/**
 * Patches the test offer docs created earlier for AVY-2ZK4-HNRP / AVY-EHFD-C527 / AVY-EN5L-K64H
 * with the two fields src/services/offers.ts's display filtering requires that the create
 * scripts never set: `country` (effectiveCountry() defaults missing ones to "India", so a
 * Canada-country user never matches) and `folder` (compared directly against the category
 * screen's folder name, undefined never matches). Naanna Restaurant's own merchant doc is
 * country: "Canada", category: "Food" — matching receiveInvoice's own `folder: merchantDoc.category`.
 */
import { initializeApp } from "firebase/app";
import { getFirestore, collection, query, where, getDocs, updateDoc } from "firebase/firestore";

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

const ids = ["AVY-2ZK4-HNRP", "AVY-EHFD-C527", "AVY-EN5L-K64H"];

async function main() {
  for (const id of ids) {
    const snap = await getDocs(
      query(collection(db, "offers"), where("avyayaId", "==", id), where("merchant", "==", "Naanna Restaurant"))
    );
    for (const d of snap.docs) {
      await updateDoc(d.ref, { country: "Canada", folder: "Food" });
      console.log(`Patched ${id} offer ${d.id}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
