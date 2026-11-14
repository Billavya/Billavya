/**
 * Static wiring checks for the Profile sub-screens.
 *
 * A React Native screen can't be rendered here, so this verifies the things
 * that silently break without one: a route registered but never navigated
 * to, a form field that is collected but never saved, a save that updates
 * local state before the remote write succeeded, and a password screen that
 * asks for the current password without actually checking it.
 *
 *   node scripts/test-profile-features.mjs
 */
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const root = path.join(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

let failures = 0;
const check = (name, cond, detail = "") => {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${cond || !detail ? "" : "  — " + detail}`);
  if (!cond) failures++;
};

const nav = read("src/navigation/RootNavigator.tsx");
const profile = read("src/screens/ProfileScreen.tsx");
const personal = read("src/screens/PersonalDetailsScreen.tsx");
const loyalty = read("src/screens/LoyaltyCardsScreen.tsx");
const password = read("src/screens/ChangePasswordScreen.tsx");
const contact = read("src/screens/ContactUsScreen.tsx");
const account = read("src/utils/account.ts");
const profiles = read("src/services/profiles.ts");

console.log("\n[1] every screen is registered AND reachable");
for (const [route, file] of [
  ["PersonalDetails", "PersonalDetailsScreen"],
  ["LoyaltyCards", "LoyaltyCardsScreen"],
  ["ChangePassword", "ChangePasswordScreen"],
  ["ContactUs", "ContactUsScreen"],
]) {
  check(`${route} imported`, nav.includes(`@/screens/${file}`));
  check(`${route} has a Stack.Screen`, new RegExp(`name="${route}"`).test(nav));
  check(`${route} is navigated to from Profile`, profile.includes(`"${route}"`), "registered but unreachable");
}

console.log("\n[2] every screen can get back out");
for (const [name, src] of [["personal", personal], ["loyalty", loyalty], ["password", password], ["contact", contact]]) {
  check(`${name} wires a back action`, /navigation\.goBack\(\)/.test(src));
  check(`${name} uses the shared frame`, /SettingsScreenFrame/.test(src));
}

console.log("\n[3] personal details actually saves every requested field");
const FIELDS = ["firstName", "lastName", "phone", "city", "province", "postal", "address"];
for (const f of FIELDS) {
  check(`${f} has a state binding`, new RegExp(`\\[${f},\\s*set`, "i").test(personal) || new RegExp(`useState\\(account\\?\\.${f}`).test(personal));
}
const saveCall = /setDetails\(\{([^}]*)\}\)/.exec(personal);
check("setDetails is called with all seven fields", !!saveCall && FIELDS.every((f) => saveCall[1].includes(f)),
  saveCall ? saveCall[1].replace(/\s+/g, " ").trim() : "no setDetails call");
check("address is marked optional in the UI", /optional/.test(personal));
check("email is read-only (it is the document key)", /can't be changed here/.test(personal));
check("a failed save is surfaced, not swallowed", /Couldn't save/.test(personal));

console.log("\n[4] the data layer persists what the screens send");
check("ProfileRecord carries the new fields", FIELDS.slice(2).every((f) => new RegExp(`${f}\\?:`).test(profiles)), "missing field on ProfileRecord");
check("Account carries the new fields", FIELDS.slice(2).every((f) => new RegExp(`${f}\\?:`).test(account)));
check("toAccount maps them through", FIELDS.slice(2).every((f) => new RegExp(`${f}: p\\.${f}`).test(account)), "a field would be dropped on reload");
check("updateProfileDetails exists", /export async function updateProfileDetails/.test(profiles));
check("cleared fields are deleted, not stored as empty strings", /deleteField\(\)/.test(profiles));
const setDetailsBody = account.slice(account.indexOf("const setDetails ="), account.indexOf("const setLoyaltyCards ="));
check("setDetails awaits the remote write before touching local state",
  setDetailsBody.includes("await updateProfileDetails(") &&
    setDetailsBody.indexOf("await updateProfileDetails(") < setDetailsBody.indexOf("setAccountState("),
  "local state must not be updated optimistically");
check("setLoyaltyCards awaits the remote write too",
  /await updateProfileLoyaltyCards\([\s\S]{0,300}?setAccountState\(next\)/.test(account));

console.log("\n[5] loyalty cards: add many, close, remove");
check("has an Add action", /Add card/.test(loyalty));
check("has a Close action", /title="Close"/.test(loyalty));
check("form stays open after adding (so several can be added)", /the form stays open/.test(loyalty));
check("clears the inputs after each add", /setName\(""\);\s*\n\s*setNumber\(""\)/.test(loyalty));
check("rejects a card with no name", /store or brand name/i.test(loyalty));
check("rejects a card with no number", /number printed on the card/i.test(loyalty));
check("removal asks for confirmation", /Alert\.alert\("Remove card\?"/.test(loyalty));
check("each card has a stable id", /function cardId\(\)/.test(loyalty));
check("cards persist via setLoyaltyCards", /setLoyaltyCards\(/.test(loyalty));
check("Profile shows the card count", /cardCount/.test(profile));

console.log("\n[6] password change actually verifies the current password");
check("re-authenticates before updating", /reauthenticateWithCredential/.test(password), "current password would be collected and ignored");
check("re-auth happens BEFORE updatePassword",
  password.indexOf("reauthenticateWithCredential") < password.indexOf("updatePassword(user"));
check("uses the typed current password as the credential", /EmailAuthProvider\.credential\(user\.email, current\)/.test(password));
check("enforces a minimum length", /MIN_LENGTH = \d+/.test(password));
check("rejects a mismatch", /don't match/.test(password));
check("rejects reusing the current password", /same as your current password/.test(password));
check("maps Firebase error codes to readable text", /auth\/wrong-password/.test(password) && /auth\/requires-recent-login/.test(password));
check("never prints a raw SDK error", !/e\?\.message/.test(password), "a raw SDK string would leak to the UI");

console.log("\n[7] contact us");
check("opens the device mail app", /Linking\.openURL/.test(contact));
check("checks a mail client exists first", /canOpenURL/.test(contact));
check("handles having no mail app", /No mail app is set up/.test(contact));
check("attaches account identifiers for support", /Avyaya ID:/.test(contact));
check("requires a subject and a message", /Add a subject/.test(contact) && /Tell us what happened/.test(contact));

console.log("\n[8] nothing native was added (OTA must be able to carry this)");
// The real condition for an OTA to work is that no dependency changed — a
// new native module needs a rebuild. Ask git, rather than guessing from
// package names (expo-file-system, for instance, was already here).
const pkgChanged = execSync("git diff HEAD --name-only -- package.json package-lock.json", { cwd: root })
  .toString()
  .trim();
check("package.json / lockfile untouched", pkgChanged === "", pkgChanged || "(clean)");

const DEPS = new Set(Object.keys(JSON.parse(read("package.json")).dependencies || {}));
for (const [name, src] of [["personal", personal], ["loyalty", loyalty], ["password", password], ["contact", contact]]) {
  // Bare module specifiers only — relative and @/ aliases are our own code.
  const bare = [...src.matchAll(/from "([^"]+)"/g)]
    .map((m) => m[1])
    .filter((m) => !m.startsWith(".") && !m.startsWith("@/"));
  const unknown = bare.filter((m) => {
    const pkgName = m.startsWith("@") ? m.split("/").slice(0, 2).join("/") : m.split("/")[0];
    if (DEPS.has(pkgName)) return false;
    // @firebase/* resolves through the `firebase` dependency and is imported
    // this way deliberately across the app (config/firebase.ts explains why).
    return !(pkgName.startsWith("@firebase/") && DEPS.has("firebase"));
  });
  check(`${name} imports only declared dependencies`, unknown.length === 0, unknown.join(", "));
}
check("profile image was deliberately NOT built", !/ImagePicker|launchImageLibrary/.test(profile + personal));

console.log(`\n${failures ? `${failures} FAILURE(S)` : "All checks passed."}`);
process.exit(failures ? 1 : 0);
