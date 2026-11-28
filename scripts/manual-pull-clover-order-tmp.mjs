/**
 * One-off verification: since cloverWebhook isn't receiving push events yet
 * (merchant-generated tokens don't register as an OAuth app install), this
 * manually does what that webhook WOULD do — list recent orders for Test
 * Merchant using the stored access token, find the one with an Avyaya ID in
 * its note, and forward it into receiveInvoice. Proves the translation
 * logic works end-to-end, independent of the webhook delivery problem.
 */
import { initializeApp } from "firebase/app";
import { getFirestore, doc, getDoc } from "firebase/firestore";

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

const CLOVER_MERCHANT_ID = "095WDXSWT34P1";
const CLOVER_API_BASE = "https://apisandbox.dev.clover.com";
const AVYAYA_ID_EXTRACT_RE = /(AVY|SNB)-[A-Z0-9]{4}-[A-Z0-9]{4}/i;

async function main() {
  const connSnap = await getDoc(doc(db, "cloverConnections", CLOVER_MERCHANT_ID));
  if (!connSnap.exists()) throw new Error("No cloverConnections doc found for " + CLOVER_MERCHANT_ID);
  const conn = connSnap.data();

  const listRes = await fetch(`${CLOVER_API_BASE}/v3/merchants/${CLOVER_MERCHANT_ID}/orders?expand=lineItems&orderBy=createdTime DESC&limit=5`, {
    headers: { Authorization: `Bearer ${conn.accessToken}` },
  });
  const listJson = await listRes.json();
  if (!listRes.ok) {
    console.error("Could not list orders:", listRes.status, listJson);
    process.exit(1);
  }
  const orders = (listJson.elements || []);
  console.log(`Found ${orders.length} recent order(s).`);
  if (!orders.length) {
    console.log("No orders found at all — the sale may not have synced yet, or orders need a moment to appear.");
    process.exit(0);
  }

  for (const o of orders) {
    console.log(`- order ${o.id} | note: ${JSON.stringify(o.note || "")} | total: ${o.total}`);
  }

  const match = orders.find((o) => AVYAYA_ID_EXTRACT_RE.test(String(o.note || "")));
  if (!match) {
    console.log("\nNone of the recent orders have an Avyaya ID in their note.");
    process.exit(0);
  }

  const avyayaId = String(match.note).match(AVYAYA_ID_EXTRACT_RE)[0].toUpperCase();
  const lineItems = (match.lineItems && match.lineItems.elements) || [];
  const items = lineItems.map((li) => ({ name: li.name || "Item", qty: 1, unit: (li.price || 0) / 100 }));
  console.log(`\nMatched order ${match.id} -> avyayaId ${avyayaId}, ${items.length} item(s).`);
  if (!items.length) {
    console.log("No line items on this order — nothing to forward.");
    process.exit(0);
  }

  const receiveRes = await fetch("https://us-central1-letsgetdirty.cloudfunctions.net/receiveInvoice", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${conn.avyayaApiKey}` },
    body: JSON.stringify({
      avyayaId,
      items,
      discount: 0,
      tax: (match.taxAmount || 0) / 100,
      orderType: "Walk-in",
      invoiceNo: String(match.id),
      merchantName: conn.avyayaBusinessName,
      merchantAddress: conn.merchantAddress || "Address on file with Clover",
      transactionTime: new Date(match.createdTime || Date.now()).toISOString(),
    }),
  });
  const receiveJson = await receiveRes.json();
  console.log("\nreceiveInvoice response:", receiveRes.status, JSON.stringify(receiveJson));
}

main().catch((err) => {
  console.error("Fatal:", err.message);
  process.exit(1);
});
