/**
 * One-off: creates a brand-new Avyaya merchant record specifically for Clover
 * Flex sandbox testing, and mints its apiKey in the same step (safe — this is
 * a new doc, not rotating an existing live merchant's key). Prints the key
 * once, same as scripts/generate-pos-api-key.mjs.
 */
import { initializeApp } from "firebase/app";
import { getFirestore, collection, addDoc } from "firebase/firestore";
import crypto from "node:crypto";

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

function generateKey() {
  return "bavy_live_" + crypto.randomBytes(24).toString("hex");
}

async function main() {
  // Never write the password here: this repository is public.
  const testPassword = process.env.CLOVER_TEST_PASSWORD;
  if (!testPassword) throw new Error("Set CLOVER_TEST_PASSWORD first.");
  const apiKey = generateKey();
  const businessName = "Avyaya Clover Test";
  const userId = "avyaya-clover-test";

  const ref = await addDoc(collection(db, "merchants"), {
    firstName: "Avyaya",
    lastName: "Clover Test",
    businessName,
    street: "100 Test Street",
    city: "Toronto",
    province: "Ontario",
    postal: "M5V 2T6",
    address: "100 Test Street, Toronto, Ontario, M5V 2T6",
    gstin: "",
    country: "Canada",
    anniversary: "",
    category: "Restaurant",
    email: "avyaya-clover-test@example.com",
    userId,
    password: testPassword,
    apiKey,
    createdAtMs: Date.now(),
  });

  console.log(`Created merchant "${businessName}" (doc id: ${ref.id})`);
  console.log("");
  console.log("Merchant API key for the Flex app's 'Set merchant API key' prompt:");
  console.log("");
  console.log(`  ${apiKey}`);
  console.log("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
