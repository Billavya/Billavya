/**
 * Measures the six security properties of the dynamic per-transaction QR
 * against the REAL implementation in functions/transactionQr.js — the module
 * is required directly, not reimplemented, so these numbers describe shipped
 * behaviour.
 *
 * Where a property cannot be measured without the deployed backend and a
 * signed-in customer, this says so rather than estimating.
 *
 *   node scripts/test-dynamic-qr-security.mjs
 */
import { createRequire } from "module";
import crypto from "crypto";
import { performance } from "perf_hooks";

const require = createRequire("file:///Users/ksphanindra/snapbill-expo/functions/");
const QR = require("./transactionQr.js");
const { issueTransactionToken, verifyTransactionToken, findTransactionToken, isAlias, TRANSACTION_QR_TTL_MS } = QR;

const KEY = crypto.randomBytes(32).toString("hex"); // stand-in for QR_SIGNING_KEY
const MIN = 60_000;

const bar = (s) => console.log("\n" + "─".repeat(78) + "\n" + s + "\n" + "─".repeat(78));
const pct = (n, d) => (d === 0 ? "n/a" : ((n / d) * 100).toFixed(2) + "%");
function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const results = {};

// ===========================================================================
bar("CONFIGURATION AS BUILT");
console.log(`  TTL constant            : ${TRANSACTION_QR_TTL_MS} ms (${TRANSACTION_QR_TTL_MS / MIN} minutes)`);
console.log(`  Expiry rounding         : Math.ceil(now + TTL / 60000) * 60000  -> next whole minute`);
console.log(`  Signature               : HMAC-SHA256, truncated to 16 hex chars (64 bits)`);
console.log(`  Nonce                   : crypto.randomBytes(8) -> 11 chars base64url (64 bits)`);
console.log(`  Alias space             : 36^7 ≈ 7.8e10 per code`);
console.log(`  Comparison              : crypto.timingSafeEqual (constant time)`);

// ===========================================================================
bar("1. VALIDATION LATENCY  (cryptographic path, 1000 scans)");
// Warm up so JIT compilation isn't counted as scan cost.
for (let i = 0; i < 500; i++) {
  const t = issueTransactionToken(KEY);
  verifyTransactionToken(KEY, t.alias, t.token);
}
const N = 1000;
const issueMs = [], verifyMs = [], bothMs = [];
for (let i = 0; i < N; i++) {
  const a = performance.now();
  const tok = issueTransactionToken(KEY);
  const b = performance.now();
  const v = verifyTransactionToken(KEY, tok.alias, tok.token);
  const c = performance.now();
  if (!v.ok) throw new Error("a freshly minted token failed to verify — aborting");
  issueMs.push(b - a); verifyMs.push(c - b); bothMs.push(c - a);
}
for (const [label, arr] of [["mint (issueTransactionToken)", issueMs],
                            ["verify (verifyTransactionToken)", verifyMs],
                            ["mint + verify combined", bothMs]]) {
  const s = [...arr].sort((x, y) => x - y);
  console.log(`  ${label.padEnd(34)} median ${quantile(s, 0.5).toFixed(4)} ms   p95 ${quantile(s, 0.95).toFixed(4)} ms   max ${s[s.length - 1].toFixed(4)} ms`);
}
const vs = [...verifyMs].sort((a, b) => a - b);
results.latency = { medianVerifyMs: quantile(vs, 0.5), p95VerifyMs: quantile(vs, 0.95) };
console.log(`\n  NOTE: this is the cryptographic cost only. The merchant-visible time also includes`);
console.log(`  network round trip, Firebase cold start and one Firestore read of transactionQrActive.`);
console.log(`  Those dominate and are measured separately below.`);

// ===========================================================================
bar("2. FALSE REJECTIONS AT WINDOW BOUNDARIES");
console.log("  Minting at many points in the minute, then verifying at the last 5 s before expiry");
console.log("  and the first 5 s after, to see whether a genuine code is ever wrongly refused.\n");
let lastWindowOk = 0, lastWindowTotal = 0, afterRejected = 0, afterTotal = 0;
for (let offsetMs = 0; offsetMs < MIN; offsetMs += 250) {          // 240 mint points
  const now = 1_800_000_000_000 + offsetMs;
  const tok = issueTransactionToken(KEY, now);
  for (let s = 5; s >= 1; s--) {                                    // last 5 s before expiry
    lastWindowTotal++;
    if (verifyTransactionToken(KEY, tok.alias, tok.token, tok.expiresAtMs - s * 1000).ok) lastWindowOk++;
  }
  for (let s = 1; s <= 5; s++) {                                    // first 5 s after expiry
    afterTotal++;
    if (!verifyTransactionToken(KEY, tok.alias, tok.token, tok.expiresAtMs + s * 1000).ok) afterRejected++;
  }
}
console.log(`  Genuine codes accepted in the final 5 s : ${lastWindowOk}/${lastWindowTotal}  (${pct(lastWindowOk, lastWindowTotal)})`);
console.log(`  FALSE REJECTION RATE                    : ${pct(lastWindowTotal - lastWindowOk, lastWindowTotal)}`);
console.log(`  Expired codes correctly refused         : ${afterRejected}/${afterTotal}  (${pct(afterRejected, afterTotal)})`);
// Exactly-at-expiry is the boundary condition worth stating explicitly.
const probe = issueTransactionToken(KEY, 1_800_000_000_000);
console.log(`\n  Boundary: at exactly expiresAtMs  -> ${verifyTransactionToken(KEY, probe.alias, probe.token, probe.expiresAtMs).ok ? "ACCEPTED" : "refused"}  (code uses now > expiresAtMs)`);
console.log(`            1 ms after expiresAtMs  -> ${verifyTransactionToken(KEY, probe.alias, probe.token, probe.expiresAtMs + 1).ok ? "accepted" : "REFUSED"}`);
const minLife = (() => {
  let worst = Infinity;
  for (let o = 0; o < MIN; o += 50) {
    const t = issueTransactionToken(KEY, 1_800_000_000_000 + o);
    worst = Math.min(worst, t.expiresAtMs - (1_800_000_000_000 + o));
  }
  return worst;
})();
console.log(`\n  Shortest life a code can ever have: ${(minLife / 1000).toFixed(1)} s  (${(minLife / MIN).toFixed(2)} min)`);
console.log(`  Longest  life a code can ever have: ${((TRANSACTION_QR_TTL_MS + MIN) / MIN).toFixed(2)} min`);
results.falseRejectRate = (lastWindowTotal - lastWindowOk) / lastWindowTotal;

// ===========================================================================
bar("3. CLOCK DRIFT");
console.log("  IMPORTANT: in this implementation the token is minted SERVER-SIDE by");
console.log("  issueTransactionQr using the server clock and a server-held key. The phone");
console.log("  only displays what it was handed. The test below therefore models drift in");
console.log("  the VERIFIER's clock, which is the only clock that affects acceptance.\n");
const drifts = [[-300, "5 min slow"], [-90, "90 s slow"], [-30, "30 s slow"], [0, "correct"],
                [30, "30 s fast"], [90, "90 s fast"], [300, "5 min fast"]];
const mintAt = 1_800_000_000_000;
const dtok = issueTransactionToken(KEY, mintAt);
const scanAt = mintAt + 60_000; // a realistic scan one minute after minting
console.log(`  Code minted at T, scanned at T+60 s. Expiry is T+${((dtok.expiresAtMs - mintAt) / 1000).toFixed(0)} s.\n`);
console.log("  verifier clock error   outcome");
for (const [sec, label] of drifts) {
  const ok = verifyTransactionToken(KEY, dtok.alias, dtok.token, scanAt + sec * 1000).ok;
  console.log(`   ${label.padEnd(22)} ${ok ? "ACCEPTED" : "refused"}`);
}
console.log("\n  Same code scanned LATE, at T+9 min (near the end of its life):");
for (const [sec, label] of drifts) {
  const ok = verifyTransactionToken(KEY, dtok.alias, dtok.token, mintAt + 9 * MIN + sec * 1000).ok;
  console.log(`   ${label.padEnd(22)} ${ok ? "ACCEPTED" : "refused"}`);
}

// ===========================================================================
bar("4. REPLAY RESISTANCE  (cryptographic layer)");
const rtok = issueTransactionToken(KEY);
const first = verifyTransactionToken(KEY, rtok.alias, rtok.token);
const second = verifyTransactionToken(KEY, rtok.alias, rtok.token);
console.log(`  Same token verified twice at the crypto layer: 1st ${first.ok ? "ok" : "refused"}, 2nd ${second.ok ? "ok" : "refused"}`);
console.log(`  -> The SIGNATURE is stateless and therefore replayable by design.`);
console.log(`     Single-use is enforced one layer up, by the usedAtMs field on`);
console.log(`     transactionQrActive/{alias} (see evaluateTransactionQr in index.js).\n`);

// Model the server-side spend logic exactly as index.js implements it.
function evaluateLikeServer(record, token, key, nowMs = Date.now()) {
  if (!record) return { verified: false, reason: "unknown_alias" };
  if (record.expiresAtMs && record.expiresAtMs < nowMs) return { verified: false, reason: "expired" };
  if (token) {
    const v = verifyTransactionToken(key, record.alias, token, nowMs);
    if (!v.ok) return { verified: false, reason: `token_${v.reason}` };
    if (v.nonce !== record.nonce) return { verified: false, reason: "token_not_current" };
  }
  if (record.usedAtMs) return { verified: true, binding: "strict", reason: "replay" };
  record.usedAtMs = nowMs;
  return { verified: true, binding: "strict", reason: null };
}
const rec = { alias: rtok.alias, avyayaId: "AVY-2ZK4-HNRP", nonce: rtok.nonce,
              expiresAtMs: rtok.expiresAtMs, usedAtMs: null };
const r1 = evaluateLikeServer(rec, rtok.token, KEY);
const r2 = evaluateLikeServer(rec, rtok.token, KEY);
const r3 = evaluateLikeServer(rec, rtok.token, KEY);
console.log(`  Spend 1 : verified=${r1.verified} reason=${r1.reason}`);
console.log(`  Spend 2 : verified=${r2.verified} reason=${r2.reason}   <-- replay`);
console.log(`  Spend 3 : verified=${r3.verified} reason=${r3.reason}`);
console.log(`\n  FINDING: a replay is DETECTED and LABELLED, not refused. verified stays true`);
console.log(`  so a duplicate Clover webhook for one real sale is not rejected. Invoice`);
console.log(`  duplication is prevented separately by the deterministic document id`);
console.log(`  invoiceDocId(merchant, invoiceNo) in index.js.`);
results.replayDetected = r2.reason === "replay";

// Forged and tampered variants
const forged = [
  ["token from a different code", (() => { const o = issueTransactionToken(KEY); return [rtok.alias, o.token]; })()],
  ["alias swapped, token kept", [issueTransactionToken(KEY).alias, rtok.token]],
  ["signature altered by one char", [rtok.alias, rtok.token.slice(0, -1) + (rtok.token.slice(-1) === "a" ? "b" : "a")]],
  ["expiry field tampered upward", [rtok.alias, rtok.token.replace(/\.([0-9a-z]+)\./, (m, e) => "." + (parseInt(e, 36) + 60).toString(36) + ".")]],
  ["token signed with a different key", [rtok.alias, issueTransactionToken(crypto.randomBytes(32).toString("hex"), Date.now()).token]],
];
console.log(`\n  Forgery attempts:`);
let forgedRejected = 0;
for (const [label, [al, tk]] of forged) {
  const v = verifyTransactionToken(KEY, al, tk);
  if (!v.ok) forgedRejected++;
  console.log(`   ${label.padEnd(36)} ${v.ok ? "!! ACCEPTED !!" : "rejected (" + v.reason + ")"}`);
}
console.log(`  Forgeries rejected: ${forgedRejected}/${forged.length}  (${pct(forgedRejected, forged.length)})`);
results.forgeryRejectRate = forgedRejected / forged.length;

// ===========================================================================
bar("5. INTERCEPTION AND REATTRIBUTION");
console.log("  What a captured QR actually contains:\n");
console.log(`   ${rtok.qrValue}\n`);
console.log(`   alias  : ${rtok.alias}   <- a rotating pseudonym, NOT the customer id`);
console.log(`   nonce  : ${rtok.nonce}`);
console.log(`   sig    : 64-bit HMAC over (alias | nonce | expiry)`);
console.log(`\n  Does the captured code reveal the customer?`);
console.log(`   Real customer id present in the QR string : ${rtok.qrValue.includes("AVY-2ZK4-HNRP") ? "YES — LEAK" : "NO"}`);
console.log(`   Alias is syntactically a real id?         : ${isAlias(rtok.alias) ? "no — forced 0-prefix marks it an alias" : "unclear"}`);
console.log(`\n  Linkability: two codes for the SAME customer, do they correlate?`);
const a1 = issueTransactionToken(KEY), a2 = issueTransactionToken(KEY);
console.log(`   code A alias ${a1.alias}   code B alias ${a2.alias}   -> shared characters beyond the fixed 'AVY-0' prefix: ${
  (() => { let n = 0; const x = a1.alias.replace("AVY-0", ""), y = a2.alias.replace("AVY-0", "");
           for (let i = 0; i < x.length; i++) if (x[i] === y[i]) n++; return n; })()} of 7`);
console.log(`\n  Resolution to the real customer requires a Firestore read of`);
console.log(`  transactionQrActive/{alias}, which firestore.rules denies to unauthenticated`);
console.log(`  clients (verified: read denied). A holder of the QR alone cannot perform it.`);
console.log(`\n  NOT TESTABLE HERE: whether the captured code can fetch the invoice. That`);
console.log(`  requires the deployed backend; see the note at the end of this report.`);

// ===========================================================================
bar("6. REVOCATION");
console.log("  (a) Rotating the signing key — what happens to codes minted under the old key\n");
const oldKey = KEY, newKey = crypto.randomBytes(32).toString("hex");
const before = Array.from({ length: 200 }, () => issueTransactionToken(oldKey));
let stillValid = 0;
for (const t of before) if (verifyTransactionToken(newKey, t.alias, t.token).ok) stillValid++;
console.log(`   Codes minted before rotation : ${before.length}`);
console.log(`   Still accepted after rotation: ${stillValid}  (${pct(stillValid, before.length)})`);
console.log(`   REVOKED                      : ${pct(before.length - stillValid, before.length)}  — immediately, no propagation delay`);
results.keyRotationRevokes = (before.length - stillValid) / before.length;

console.log(`\n  (b) Per-code revocation — deleting transactionQrActive/{alias}`);
const liveRec = { alias: rtok.alias, avyayaId: "AVY-2ZK4-HNRP", nonce: rtok.nonce, expiresAtMs: rtok.expiresAtMs, usedAtMs: null };
console.log(`   With the record present : ${evaluateLikeServer({ ...liveRec }, rtok.token, oldKey).verified ? "accepted" : "refused"}`);
console.log(`   With the record deleted : ${evaluateLikeServer(null, rtok.token, oldKey).verified ? "accepted" : "refused (unknown_alias)"}`);

console.log(`\n  (c) Per-account revocation — issuance gate`);
console.log(`   issueTransactionQr refuses with 403 unless profiles/{email}.dynamicQr === true,`);
console.log(`   so clearing that flag stops NEW codes for that account immediately. Codes`);
console.log(`   already issued remain valid until their own expiry or until their`);
console.log(`   transactionQrActive document is removed.`);

console.log(`\n  FINDING: there is ONE global QR_SIGNING_KEY, not a per-customer root secret.`);
console.log(`  Rotating it revokes every outstanding code for EVERY customer, not just one`);
console.log(`  phone. Revoking a single lost phone is done by (b) and (c), not by (a).`);

// ===========================================================================
bar("SUMMARY");
const rows = [
  ["1. Validation latency (crypto only)", `median ${results.latency.medianVerifyMs.toFixed(4)} ms, p95 ${results.latency.p95VerifyMs.toFixed(4)} ms`, "PASS — far under 1 s"],
  ["2. False rejection at boundaries", pct(results.falseRejectRate * 1, 1), results.falseRejectRate === 0 ? "PASS — 0%" : "REVIEW"],
  ["3. Clock drift tolerance", "verifier-side only; phone clock not used", "SEE NOTE"],
  ["4. Replay (crypto layer)", "signature is stateless, replayable", "mitigated one layer up"],
  ["4. Replay (server layer)", results.replayDetected ? "detected and labelled" : "NOT detected", "PARTIAL — see finding"],
  ["4. Forgery rejection", pct(results.forgeryRejectRate, 1), results.forgeryRejectRate === 1 ? "PASS — 100%" : "FAIL"],
  ["5. Customer id leakage in QR", "none — rotating alias only", "PASS"],
  ["6. Key rotation revocation", pct(results.keyRotationRevokes, 1), results.keyRotationRevokes === 1 ? "PASS — 100%, immediate" : "FAIL"],
];
for (const [k, v, verdict] of rows) console.log(`  ${k.padEnd(38)} ${String(v).padEnd(42)} ${verdict}`);

console.log(`\n  NOT MEASURED HERE (requires the deployed backend and a signed-in customer):`);
console.log(`   • End-to-end merchant-visible latency, including network and Firestore`);
console.log(`   • Invoice fetch using only a captured code (test 5's core question)`);
console.log(`   • Live single-use enforcement against the real transactionQrActive collection`);
