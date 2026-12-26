// A customer's Avyaya ID: AVY- and eight random characters. It says nothing
// about the person, and only the server hands one out (createProfile in
// index.js), so nobody can pick an ID that belongs to someone else.
const crypto = require("crypto");

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I, which look alike

function newProfileId() {
  const raw = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
  return `AVY-${raw.slice(0, 4)}-${raw.slice(4)}`;
}

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** What a new profile holds from the request. Anything else sent is ignored, an ID above all. */
function profileFields(body) {
  const { firstName, lastName, device } = body || {};
  const facts = device && typeof device === "object" && !Array.isArray(device)
    ? Object.entries(device).filter(([k, v]) => /^\w{1,30}$/.test(k) && ["string", "number", "boolean"].includes(typeof v)).slice(0, 12).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 100) : v]) : [];
  return { firstName: text(firstName, 40), lastName: text(lastName, 40), ...(facts.length && { device: Object.fromEntries(facts) }) };
}

module.exports = { newProfileId, profileFields };
