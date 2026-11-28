import { initializeApp } from "firebase/app";
import { getFirestore, collection, getDocs, query, orderBy, limit } from "firebase/firestore";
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
const snap = await getDocs(collection(db, "campaigns"));
const docs = snap.docs.map(d => ({id: d.id, ...d.data()})).sort((a,b) => (b.createdAtMs||0) - (a.createdAtMs||0)).slice(0,5);
docs.forEach(d => console.log(JSON.stringify({id: d.id, businessName: d.businessName, paid: d.paid, stripeSessionId: d.stripeSessionId, createdAtMs: d.createdAtMs}, null, 2)));
