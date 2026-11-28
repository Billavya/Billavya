/**
 * One-off debug: fetches a real Clover order via REST (using the stored OAuth connection) and
 * dumps its raw discounts/lineItems.discounts JSON, to see whether CloverOrderTagger.applyDiscount
 * actually landed a discount on the order, and in what shape — rather than guess at why
 * cloverWebhook's cloverOrderDiscountCents() might not be finding it.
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

const CLOVER_API_BASE = "https://apisandbox.dev.clover.com";
const orderIds = ["Y7HBYXW62H9X8", "VTTWVC6WAJ95Y"];

async function main() {
  const connSnap = await getDocs(collection(db, "cloverConnections"));
  if (connSnap.empty) {
    console.error("No cloverConnections docs found.");
    return;
  }
  const connDoc = connSnap.docs[0];
  const conn = connDoc.data();
  const cloverMerchantId = connDoc.id;
  console.log(`Using cloverMerchantId: ${cloverMerchantId}`);

  for (const orderId of orderIds) {
    console.log(`\n=== Order ${orderId} ===`);
    const res = await fetch(
      `${CLOVER_API_BASE}/v3/merchants/${cloverMerchantId}/orders/${orderId}?expand=lineItems,payments,discounts,lineItems.discounts`,
      { headers: { Authorization: `Bearer ${conn.accessToken}` } }
    );
    const order = await res.json();
    if (!res.ok) {
      console.log("HTTP error:", res.status, JSON.stringify(order));
      continue;
    }
    console.log("order.note:", order.note);
    console.log("order.discounts:", JSON.stringify(order.discounts, null, 2));
    const lineItems = (order.lineItems && order.lineItems.elements) || [];
    lineItems.forEach((li, i) => {
      console.log(`lineItem[${i}] discounts:`, JSON.stringify(li.discounts, null, 2));
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
