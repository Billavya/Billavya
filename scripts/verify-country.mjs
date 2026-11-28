import { initializeApp } from "firebase/app";
import { getFirestore, collection, query, where, getDocs } from "firebase/firestore";
const firebaseConfig = {
  apiKey: "AIzaSyC_-oQ0MY2anXHrD_Bm-4-exLmHRZb4Apk", authDomain: "letsgetdirty.firebaseapp.com",
  projectId: "letsgetdirty", storageBucket: "letsgetdirty.firebasestorage.app",
  messagingSenderId: "877273017008", appId: "1:877273017008:web:e2e643c331701fd33de975",
};
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const snap = await getDocs(query(collection(db, "offers"), where("avyayaId", "==", "AVY-2ZK4-HNRP"), where("merchant", "==", "Naanna Restaurant")));
let wrongCountry = 0, wrongFolder = 0;
snap.docs.forEach(d => {
  const o = d.data();
  if (o.country !== "Canada") wrongCountry++;
  if (o.folder !== "Food") wrongFolder++;
});
console.log(`${snap.size} total offer docs for this id | wrong country: ${wrongCountry} | wrong folder: ${wrongFolder}`);
