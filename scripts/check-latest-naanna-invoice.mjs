import { initializeApp } from "firebase/app";
import { getFirestore, collection, query, where, getDocs } from "firebase/firestore";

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
  const snap = await getDocs(query(collection(db, "invoices"), where("merchant", "==", "Naanna Restaurant")));
  const docs = snap.docs.sort((a, b) => (b.data().createdAtMs || 0) - (a.data().createdAtMs || 0)).slice(0, 5);
  docs.forEach((d) => {
    const i = d.data();
    console.log(JSON.stringify({ id: d.id, avyayaId: i.avyayaId, total: i.total, discount: i.discount, discountCode: i.discountCode, loyaltyPoints: i.loyaltyPoints, date: i.date, createdAtMs: i.createdAtMs, invoiceNo: i.invoiceNo }, null, 2));
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
