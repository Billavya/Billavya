/**
 * Measures REAL merchant-visible validation latency against the deployed
 * backend — the same lookupOffers call the Clover Flex makes immediately
 * after scanning a customer's QR.
 *
 * This is the number that answers "how long from scan to result on screen",
 * because it includes network round trip, function invocation, merchant key
 * authentication and the Firestore reads. The cryptographic cost measured in
 * test-dynamic-qr-security.mjs is a rounding error next to it.
 *
 *   node scripts/test-qr-latency-live.mjs [iterations]
 */
import { collection, getDocs, query, where } from "firebase/firestore";
import { firestore } from "./campaign-engine.mjs";

const N = Number(process.argv[2] || 60);
const URL = "https://us-central1-letsgetdirty.cloudfunctions.net/lookupOffers";
const CUSTOMER = "AVY-2ZK4-HNRP";

const q = (s, p) => { const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
                      return s[lo] + (s[hi] - s[lo]) * (i - lo); };

const db = firestore();
const snap = await getDocs(query(collection(db, "merchants"), where("businessName", "==", "Naanna Restaurant")));
if (snap.empty) throw new Error("merchant not found");
const apiKey = snap.docs[0].data().apiKey;

console.log(`Measuring ${N} live validations against the deployed lookupOffers`);
console.log(`(the call the Flex makes right after a scan)\n`);

const cold = [], warm = [];
let failures = 0;
for (let i = 0; i < N; i++) {
  const t0 = performance.now();
  try {
    const res = await fetch(`${URL}?avyayaId=${encodeURIComponent(CUSTOMER)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    await res.text();
    const ms = performance.now() - t0;
    if (!res.ok) failures++;
    (i === 0 ? cold : warm).push(ms);
  } catch {
    failures++;
  }
  // Space the calls so this measures latency, not the effect of hammering.
  await new Promise((r) => setTimeout(r, 120));
}

const s = [...warm].sort((a, b) => a - b);
console.log(`  first call (possible cold start) : ${cold[0]?.toFixed(0)} ms`);
console.log(`  samples after that               : ${s.length}`);
console.log(`  failures                         : ${failures}`);
console.log();
console.log(`  MEDIAN (typical scan)            : ${q(s, 0.5).toFixed(0)} ms`);
console.log(`  p95   (slow scans)               : ${q(s, 0.95).toFixed(0)} ms`);
console.log(`  p99                              : ${q(s, 0.99).toFixed(0)} ms`);
console.log(`  min / max                        : ${s[0].toFixed(0)} / ${s[s.length - 1].toFixed(0)} ms`);
console.log();
const target = 1000;
const under = s.filter((x) => x < target).length;
console.log(`  Under the 1000 ms target         : ${under}/${s.length}  (${((under / s.length) * 100).toFixed(1)}%)`);
console.log(`  VERDICT                          : ${q(s, 0.95) < target ? "PASS — p95 is under 1 s" : "REVIEW — p95 exceeds 1 s"}`);
console.log(`\n  Measured from this Mac over home broadband to us-central1. A Flex on`);
console.log(`  merchant wifi in Ontario will differ; treat this as indicative, and`);
console.log(`  re-run from the till for a figure you can put in front of an examiner.`);
process.exit(0);
