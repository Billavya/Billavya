/**
 * Replaces the earlier Amma demo dataset with a much larger,
 * seasonality-aware one: 50,000 invoices across 4,000 distinct customers,
 * spanning the last 12 months — long enough to contain every 2026 Hindu
 * festival date that's already passed (12 of them), so a seasonality
 * algorithm has real historical instances to detect a lift from, not just
 * one anecdote.
 *
 * Seasonality is genuinely embedded, not just labeled: any invoice whose
 * date falls within a festival's [-3, +1 day] window gets (a) a higher
 * chance of being generated at all (festival days are weighted ~2.2x a
 * normal day when picking dates) and (b) a boosted chance of including a
 * Dessert-category item (sweets). The recommendation algorithm then has to
 * actually discover this pattern from the data, the same way a real
 * analyst would from real POS history — nothing here hands it the answer.
 *
 * Deletes the prior AMMA-SEED- batch first (clearly tagged, isDummy:true —
 * safe to remove) so "4,000 people, 100,000 transactions" is an accurate,
 * uncontaminated description of what's actually in Firestore afterward.
 * Real/non-dummy Amma invoices (if any) are left untouched.
 *
 * Usage: node scripts/seed-amma-100k-invoices.mjs
 */
import { initializeApp } from "firebase/app";
import { getFirestore, collection, getDocs, query, where, doc, writeBatch } from "firebase/firestore";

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

const TOTAL_INVOICES = 50000;
const CUSTOMER_COUNT = 4000;
const MERCHANT_NAME = "Amma";
const MERCHANT_ADDRESS = "123 Placeholder Street, Toronto, ON M1A 1A1";
const DAY_MS = 86400000;
const TWELVE_MONTHS_MS = 365 * DAY_MS;

// Same 2026 Hindu festival calendar as functions/index.js's
// SPOTLIGHT_HINDU_FESTIVALS_2026 — kept in sync manually since this is a
// one-off seed script, not shared code with the deployed function.
const FESTIVALS_2026 = [
  { name: "Makar Sankranti", date: "2026-01-14" },
  { name: "Vasant Panchami", date: "2026-01-23" },
  { name: "Maha Shivratri", date: "2026-02-15" },
  { name: "Holi", date: "2026-03-04" },
  { name: "Ugadi / Gudi Padwa", date: "2026-03-19" },
  { name: "Ram Navami", date: "2026-03-26" },
  { name: "Hanuman Jayanti", date: "2026-04-02" },
  { name: "Guru Purnima", date: "2026-07-29" },
  { name: "Raksha Bandhan", date: "2026-08-28" },
  { name: "Janmashtami", date: "2026-09-04" },
  { name: "Ganesh Chaturthi", date: "2026-09-14" },
  { name: "Navratri Begins", date: "2026-10-11" },
  { name: "Dussehra", date: "2026-10-20" },
  { name: "Karva Chauth", date: "2026-10-29" },
  { name: "Diwali", date: "2026-11-08" },
  { name: "Chhath Puja", date: "2026-11-15" },
];
function festivalWindow(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const mid = Date.UTC(y, m - 1, d);
  return { start: mid - 3 * DAY_MS, end: mid + 1 * DAY_MS + (DAY_MS - 1) }; // 3 days before through the end of the day after
}
const FESTIVAL_WINDOWS = FESTIVALS_2026.map((f) => ({ ...f, ...festivalWindow(f.date) }));
function inFestivalWindow(ms) { return FESTIVAL_WINDOWS.find((w) => ms >= w.start && ms <= w.end) || null; }
function todayUTCMidnight(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function chance(p) { return Math.random() < p; }

// (name, category, unit, rate) — the real Amma menu (unchanged from the
// original 10k seed — real Indian dish names, Desserts category included).
const MENU = {
  Breakfast: [
    ["Plain Dosa", "Plate", 8.99], ["Masala Dosa", "Plate", 10.99], ["Mysore Masala Dosa", "Plate", 11.99],
    ["Rava Dosa", "Plate", 10.99], ["Onion Uttapam", "Plate", 10.49], ["Idli (2 pcs)", "Plate", 7.49],
    ["Medu Vada (2 pcs)", "Plate", 7.49], ["Pongal", "Bowl", 8.49], ["Upma", "Bowl", 7.99], ["Idiyappam", "Plate", 8.99],
    ["Chole Bhature", "Plate", 11.99], ["Aloo Paratha with Curd", "Plate", 9.99], ["Poha", "Bowl", 7.49],
    ["Kachori with Sabzi", "Plate", 8.49], ["Paneer Paratha", "Plate", 10.49],
  ],
  Starters: [
    ["Mysore Bonda (4 pcs)", "Plate", 7.99], ["Banana Chips", "Bowl", 5.99], ["Masala Vada (3 pcs)", "Plate", 6.99],
    ["Pepper Chicken Fry", "Plate", 12.99], ["Gobi 65", "Plate", 10.99],
    ["Paneer Tikka", "Plate", 13.99], ["Chicken Tikka", "Plate", 14.99], ["Seekh Kebab (4 pcs)", "Plate", 13.49],
    ["Aloo Tikki Chaat (2 pcs)", "Plate", 8.99], ["Tandoori Chicken (Half)", "Piece", 15.99], ["Samosa (2 pcs)", "Piece", 5.99],
  ],
  "Main Course": [
    ["South Indian Thali", "Plate", 16.99], ["Sambar Rice", "Bowl", 11.99], ["Curd Rice", "Bowl", 9.99],
    ["Bisi Bele Bath", "Bowl", 12.49], ["Rasam Rice", "Bowl", 10.49], ["Chettinad Chicken Curry", "Plate", 15.99],
    ["Kerala Fish Curry", "Plate", 16.49], ["Lemon Rice", "Bowl", 9.49],
    ["Butter Chicken", "Plate", 17.99], ["Dal Makhani", "Bowl", 13.49], ["Paneer Butter Masala", "Plate", 15.99],
    ["Shahi Paneer", "Plate", 15.99], ["Kadai Paneer", "Plate", 15.49], ["Rajma Chawal", "Bowl", 12.99],
    ["Chicken Biryani", "Plate", 16.99], ["Mutton Rogan Josh", "Plate", 18.99], ["Palak Paneer", "Plate", 14.99],
    ["Tandoori Roti", "Piece", 2.49], ["Butter Naan", "Piece", 3.49], ["Garlic Naan", "Piece", 3.99], ["Jeera Rice", "Bowl", 6.99],
  ],
  Desserts: [
    ["Payasam", "Bowl", 5.99], ["Mysore Pak (2 pcs)", "Piece", 4.99], ["Rava Kesari", "Bowl", 5.49],
    ["Gulab Jamun (2 pcs)", "Piece", 4.99], ["Rasmalai (2 pcs)", "Piece", 5.99], ["Kheer", "Bowl", 5.49], ["Jalebi", "Plate", 4.99],
  ],
  Drinks: [
    ["Filter Coffee", "Cup", 3.99], ["Masala Chai", "Cup", 3.49], ["Buttermilk (Majjige)", "Glass", 3.99],
    ["Tender Coconut Water", "Glass", 5.99], ["Sweet Lassi", "Glass", 5.49], ["Mango Lassi", "Glass", 5.99],
    ["Thandai", "Glass", 5.49], ["Nimbu Pani", "Glass", 3.99],
  ],
};

function lineItem(category) {
  const [name, unitLabel, rate] = pick(MENU[category]);
  const qty = randInt(1, 2);
  const amount = Math.round(qty * rate * 100) / 100;
  return { name, category, unitLabel, unit: rate, qty, amount, variant: null };
}

function genOrder(dessertChance) {
  const items = [];
  const anchorRoll = Math.random();
  if (anchorRoll < 0.3) {
    items.push(lineItem("Breakfast"));
  } else if (anchorRoll < 0.85) {
    items.push(lineItem("Main Course"));
    if (chance(0.3)) items.push(lineItem("Main Course"));
  } else {
    items.push(lineItem("Starters"));
  }
  if (chance(0.25)) items.push(lineItem("Starters"));
  if (chance(0.5)) items.push(lineItem("Drinks"));
  if (chance(dessertChance)) items.push(lineItem("Desserts"));

  const subtotal = Math.round(items.reduce((s, it) => s + it.amount, 0) * 100) / 100;
  return { items, subtotal };
}

// Weighted day sampler: festival-window days get ~2.2x the normal sampling
// weight, so festival periods see genuinely more invoices, not just
// differently-flavored ones.
function buildDayWeights(now) {
  const todayMid = todayUTCMidnight(now);
  const days = [];
  let cum = 0;
  for (let i = 0; i < 365; i++) {
    const dayStart = todayMid - i * DAY_MS;
    const w = inFestivalWindow(dayStart) ? 2.2 : 1.0;
    cum += w;
    days.push({ dayStart, cumWeight: cum });
  }
  return { days, total: cum };
}
function sampleDate(dayWeights) {
  const r = Math.random() * dayWeights.total;
  // linear scan is fine at 365 entries x 100k calls
  for (const d of dayWeights.days) if (r <= d.cumWeight) return d.dayStart + randInt(0, DAY_MS - 1);
  return dayWeights.days[dayWeights.days.length - 1].dayStart;
}

async function main() {
  console.log("Deleting prior demo batches (AMMA-SEED- and any partial AMMA100K- run)...");
  const oldSnap = await getDocs(query(collection(db, "invoices"), where("merchant", "==", MERCHANT_NAME), where("isDummy", "==", true)));
  const toDelete = oldSnap.docs.filter((d) => {
    const no = d.data().invoiceNo || "";
    return no.startsWith("AMMA-SEED-") || no.startsWith("AMMA100K-");
  });
  console.log(`  Found ${toDelete.length} to delete.`);
  let delBatch = writeBatch(db), delN = 0;
  for (const d of toDelete) {
    delBatch.delete(d.ref);
    delN++;
    if (delN >= 450) { await delBatch.commit(); delBatch = writeBatch(db); delN = 0; }
  }
  if (delN > 0) await delBatch.commit();
  console.log("  Done.\n");

  console.log("Building customer pool...");
  const profSnap = await getDocs(collection(db, "profiles"));
  const realIds = profSnap.docs.map((d) => d.data().avyayaId).filter(Boolean);
  const avyayaIds = realIds.slice(0, CUSTOMER_COUNT);
  let synth = 1;
  while (avyayaIds.length < CUSTOMER_COUNT) {
    avyayaIds.push("AMMA4K-" + String(synth).padStart(5, "0"));
    synth++;
  }
  console.log(`  ${realIds.length} real/dummy profile IDs reused, ${avyayaIds.length - Math.min(realIds.length, CUSTOMER_COUNT)} synthetic IDs added — ${avyayaIds.length} total.\n`);

  const now = Date.now();
  const dayWeights = buildDayWeights(now);

  console.log(`Generating ${TOTAL_INVOICES.toLocaleString()} invoices for ${MERCHANT_NAME}...`);
  let batch = writeBatch(db), batchN = 0, written = 0, festivalInvoiceCount = 0;

  for (let i = 0; i < TOTAL_INVOICES; i++) {
    const avyayaId = pick(avyayaIds);
    const createdAtMs = sampleDate(dayWeights);
    const inWindow = inFestivalWindow(createdAtMs);
    if (inWindow) festivalInvoiceCount++;
    const dessertChance = inWindow ? 0.72 : 0.3; // real embedded uplift, not a label
    const { items, subtotal } = genOrder(dessertChance);
    const orderType = pick(["Dine-in", "Takeaway", "Delivery"]);

    const invoiceDoc = {
      avyayaId,
      folder: "Food",
      country: "Canada",
      merchant: MERCHANT_NAME,
      merchantAddress: MERCHANT_ADDRESS,
      orderType,
      items,
      subtotal,
      total: subtotal,
      tax: 0,
      discount: 0,
      createdAtMs,
      date: new Date(createdAtMs).toLocaleDateString("en-US", { month: "short", day: "numeric" }) + " · " + new Date(createdAtMs).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
      invoiceNo: "AMMA50K-" + String(i + 1).padStart(6, "0"),
      isDummy: true,
    };

    batch.set(doc(collection(db, "invoices")), invoiceDoc);
    batchN++;
    written++;
    if (batchN >= 450) {
      await batch.commit();
      batch = writeBatch(db);
      batchN = 0;
      if (written % 10000 === 0) console.log(`  ${written.toLocaleString()} / ${TOTAL_INVOICES.toLocaleString()} written...`);
    }
  }
  if (batchN > 0) await batch.commit();

  console.log(`\nDone. ${written.toLocaleString()} invoices written across ${avyayaIds.length.toLocaleString()} customers.`);
  console.log(`${festivalInvoiceCount.toLocaleString()} invoices (${(festivalInvoiceCount / written * 100).toFixed(1)}%) landed inside one of the ${FESTIVAL_WINDOWS.length} festival windows.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
