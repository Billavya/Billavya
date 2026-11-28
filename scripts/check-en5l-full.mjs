import { initializeApp } from "firebase/app";
import { getFirestore, doc, getDoc } from "firebase/firestore";
const firebaseConfig = {
  apiKey: "AIzaSyC_-oQ0MY2anXHrD_Bm-4-exLmHRZb4Apk", authDomain: "letsgetdirty.firebaseapp.com",
  projectId: "letsgetdirty", storageBucket: "letsgetdirty.firebasestorage.app",
  messagingSenderId: "877273017008", appId: "1:877273017008:web:e2e643c331701fd33de975",
};
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const d = await getDoc(doc(db, "invoices", "1kdk5XgSrZLBZEoPfwHg"));
console.log(JSON.stringify(d.data(), null, 2));
