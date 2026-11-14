/**
 * Verifies the identity-masking helpers in ProfileScreen actually hide what
 * they claim to. Lifts the real functions out of the source rather than
 * re-typing them, so this tests shipped behaviour.
 *
 *   node scripts/test-profile-masking.mjs
 */
import fs from "fs";
import path from "path";

const SRC = path.join(import.meta.dirname, "..", "src", "screens", "ProfileScreen.tsx");
const src = fs.readFileSync(SRC, "utf8");

function lift(name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`${name}() not found in ProfileScreen.tsx`);
  // Walk braces to the function's end, then strip TS annotations so it can
  // be evaluated as plain JS.
  let depth = 0, i = src.indexOf("{", start), end = -1;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return src.slice(start, end).replace(/:\s*string/g, "").replace(/\)\s*:\s*\w+/g, ")");
}

const { maskEmail, maskAvyayaId } = new Function(
  `${lift("maskEmail")}\n${lift("maskAvyayaId")}\nreturn { maskEmail, maskAvyayaId };`
)();

let failures = 0;
const check = (name, cond, detail = "") => {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${cond || !detail ? "" : "  — " + detail}`);
  if (!cond) failures++;
};

console.log("\n[1] email masking");
const emails = [
  ["ksphanindra@gmail.com", "ks"],
  ["a@b.com", "a"],
  ["ab@b.com", "ab"],
  ["verylongaddress@company.co.uk", "ve"],
];
for (const [email, keep] of emails) {
  const masked = maskEmail(email);
  const local = email.slice(0, email.indexOf("@"));
  const hidden = local.slice(keep.length);
  console.log(`        ${email}  ->  ${masked}`);
  check(`  keeps the domain of ${email}`, masked.endsWith(email.slice(email.indexOf("@"))));
  check(`  hides the rest of the local part`, hidden.length === 0 || !masked.includes(hidden), masked);
  check(`  never returns the address unchanged`, masked !== email, masked);
}
check("a malformed address is returned as-is rather than half-masked", maskEmail("not-an-email") === "not-an-email");

console.log("\n[2] Avyaya ID masking");
const ids = ["AVY-2ZK4-HNRP", "SNB-9QRT-4KWM", "avy-2zk4-hnrp"];
for (const id of ids) {
  const masked = maskAvyayaId(id);
  console.log(`        ${id}  ->  ${masked}`);
  check(`  ${id} keeps only the prefix`, /^[A-Z]{3}-•{4}-•{4}$/.test(masked), masked);
  const [, g1, g2] = id.split("-");
  check(`  neither payload group leaks`, !masked.toUpperCase().includes(g1.toUpperCase()) && !masked.toUpperCase().includes(g2.toUpperCase()), masked);
}
for (const bad of ["", "AVY-2ZK4", "garbage", "AVY-2ZK4-HNRP-EXTRA"]) {
  const masked = maskAvyayaId(bad);
  check(`unexpected shape ${JSON.stringify(bad)} is masked wholesale`, masked === "••••••••", masked);
}

console.log("\n[3] the screen wires both reveals");
check("email reveal state exists", /const \[showEmail, setShowEmail\] = useState\(false\)/.test(src));
check("id reveal state exists", /const \[showIdText, setShowIdText\] = useState\(false\)/.test(src));
check("both default to hidden", (src.match(/useState\(false\)/g) || []).length >= 2);
check("email renders masked unless revealed", /showEmail \? account\.email : maskEmail\(account\.email\)/.test(src));
check("id renders masked unless revealed", /showIdText \? id : maskAvyayaId\(id\)/.test(src));
check("neither reveal is persisted", !/AsyncStorage[\s\S]{0,200}showEmail/.test(src) && !/setShowEmail[\s\S]{0,80}await/.test(src));
check("each field has its own toggle", (src.match(/accessibilityLabel=\{show(Email|IdText) \?/g) || []).length === 2);

console.log(`\n${failures ? `${failures} FAILURE(S)` : "All checks passed."}`);
process.exit(failures ? 1 : 0);
