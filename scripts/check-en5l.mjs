import { initializeApp } from "firebase/app";
import { getFirestore, collection, query, where, getDocs } from "firebase/firestore";
const firebaseConfig = {
  apiKey: "AIzaSyC_-oQ0MY2anXHrD_Bm-4-exLmHRZb4Apk", authDomain: "letsgetdirty.firebaseapp.com",
  projectId: "letsgetdirty", storageBucket: "letsgetdirty.firebasestorage.app",
  messagingSenderId: "877273017008", appId: "1:877273017008:web:e2e643c331701fd33de975",
};
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const snap = await getDocs(query(collection(db, "invoices"), where("avyayaId", "==", "AVY-EN5L-K64H")));
const docs = snap.docs.map(d => ({id:d.id, ...d.data()})).sort((a,b)=>(b.createdAtMs||0)-(a.createdAtMs||0)).slice(0,5);
docs.forEach(d => console.log(JSON.stringify({id:d.id, merchant:d.merchant, total:d.total, discount:d.discount, discountCode:d.discountCode, discountPct:d.discountPct, date:d.date, createdAtMs:d.createdAtMs}, null, 2)));
if (!docs.length) console.log("NO invoices found for this avyayaId at all.");
