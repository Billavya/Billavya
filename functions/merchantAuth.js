// =============================================================================
// Merchant password handling — the server half of moving merchant sign-in off
// the client.
//
// What this replaces: merchant-portal/index.html used to query the merchants
// collection from the browser and compare `m.password === pass` in JavaScript.
// That is why the collection had to be world-readable and the passwords had to
// be plaintext — twenty of them, to anyone who asked. Comparing here instead
// removes the reason for both.
//
// scrypt, from Node's own crypto, is deliberate: it is memory-hard (so GPU
// cracking buys far less than it does against SHA-family hashes) and it ships
// with the runtime, so this adds no dependency to audit.
//
// Stored shape: `scrypt$N$r$p$<salt hex>$<hash hex>`. Parameters live inside
// the string, so raising them later doesn't strand existing hashes.
// =============================================================================
const crypto = require("crypto");

const SCRYPT_N = 16384; // CPU/memory cost
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;
const SALT_LEN = 16;
const PREFIX = "scrypt";

// Applies to NEW passwords only. Existing merchants with a shorter one can
// still sign in; verifyPassword never looks at length.
const MIN_PASSWORD_LENGTH = 8;

// The handful of guesses anyone would try first. Not a full breach list: the
// sign-in throttle does the heavy lifting, this just stops the free wins.
const COMMON = new Set([
  "password", "password1", "passw0rd", "12345678", "123456789", "1234567890",
  "11111111", "00000000", "qwertyui", "qwerty123", "iloveyou", "abcd1234",
  "abc12345", "admin123", "welcome1", "welcome123", "merchant", "merchant1", "letmein1",
]);

/** Returns a message to show the merchant, or null when the password is fine. */
function passwordProblem(password, { email = "", userId = "" } = {}) {
  const p = String(password || "");
  if (p.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (p.length > 200) return "Password must be 200 characters or fewer.";
  const low = p.toLowerCase();
  const own = [email, email.split("@")[0], userId].filter(Boolean).map((s) => s.toLowerCase());
  if (COMMON.has(low) || own.includes(low) || /^(.)\1+$/.test(low)) {
    return "That password is too easy to guess. Please choose another.";
  }
  return null;
}

/** True for a value produced by hashPassword(); false for legacy plaintext. */
function isHashed(stored) {
  return typeof stored === "string" && stored.startsWith(`${PREFIX}$`);
}

function derive(password, salt, N, r, p) {
  return new Promise((resolve, reject) => {
    // maxmem must exceed 128 * N * r or scrypt refuses to run.
    crypto.scrypt(password, salt, KEY_LEN, { N, r, p, maxmem: 256 * N * r }, (err, key) =>
      err ? reject(err) : resolve(key)
    );
  });
}

async function hashPassword(password) {
  if (typeof password !== "string" || !password) throw new Error("password required");
  const salt = crypto.randomBytes(SALT_LEN);
  const key = await derive(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return [PREFIX, SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString("hex"), key.toString("hex")].join("$");
}

/**
 * Checks a password against either a stored hash or a legacy plaintext value.
 *
 * Accepting plaintext is a migration affordance, not a fallback to keep: it
 * lets every existing merchant sign in once more, at which point the caller
 * upgrades them (see `needsUpgrade`). Once no plaintext remains, the legacy
 * branch is dead code and can be deleted.
 */
async function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string" || !stored) {
    return { ok: false, needsUpgrade: false };
  }

  if (!isHashed(stored)) {
    // Legacy plaintext. Constant-time even here, so sign-in timing can't be
    // used to probe how much of a password is right.
    const a = Buffer.from(password);
    const b = Buffer.from(stored);
    const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    return { ok, needsUpgrade: ok };
  }

  const parts = stored.split("$");
  if (parts.length !== 6) return { ok: false, needsUpgrade: false };
  const [, nRaw, rRaw, pRaw, saltHex, hashHex] = parts;
  const N = Number(nRaw), r = Number(rRaw), p = Number(pRaw);
  if (!N || !r || !p) return { ok: false, needsUpgrade: false };

  let key;
  try {
    key = await derive(password, Buffer.from(saltHex, "hex"), N, r, p);
  } catch {
    return { ok: false, needsUpgrade: false };
  }
  const expected = Buffer.from(hashHex, "hex");
  const ok = expected.length === key.length && crypto.timingSafeEqual(expected, key);

  // Re-hash if this was stored under weaker parameters than we use today.
  return { ok, needsUpgrade: ok && (N < SCRYPT_N || r < SCRYPT_R || p < SCRYPT_P) };
}

module.exports = { hashPassword, verifyPassword, isHashed, passwordProblem, MIN_PASSWORD_LENGTH };
