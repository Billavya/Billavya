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

// Admin-only collection per firestore.rules — this will fail the same way the inspect script
// did, confirming whether listing (not just reading one) is also blocked.
const snap = await getDocs(collection(db, "cloverConnections"));
console.log(`${snap.size} doc(s)`);
snap.docs.forEach((d) => console.log(d.id, "| avyayaBusinessName:", d.data().avyayaBusinessName, "| has accessToken:", !!d.data().accessToken));
