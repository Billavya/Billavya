import { initializeApp } from "firebase/app";
import { getFirestore, collection, query, where, getDocs, orderBy } from "firebase/firestore";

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

const ids = ["AVY-EHFD-C527", "AVY-EN5L-K64H", "AVY-2ZK4-HNRP"];

async function main() {
  for (const id of ids) {
    const snap = await getDocs(query(collection(db, "invoices"), where("avyayaId", "==", id)));
    console.log(`${id}: ${snap.size} invoice(s)`);
    snap.docs.forEach((d) => {
      const i = d.data();
      console.log(`  - ${i.merchant} | total ${i.total} | discount ${i.discount} | discountCode ${i.discountCode} | ${i.date} | createdAtMs ${i.createdAtMs}`);
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
