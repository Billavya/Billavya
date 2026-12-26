// From the standalone @firebase/firestore package, not the "firebase"
// wrapper's own bundled copy — see the long comment in src/config/firebase.ts
// for why mixing the two is the root cause of a real, confirmed launch crash.
import { collection, deleteField, doc, getDoc, getDocs, query, updateDoc, where } from "@firebase/firestore";
import { db, isFirebaseConfigured } from "@/config/firebase";
import type { User } from "@firebase/auth";
import { DeviceInfo } from "@/utils/device";

const CREATE_URL = "https://us-central1-letsgetdirty.cloudfunctions.net/createProfile";

export interface LoyaltyCard {
  /** Stable local id so a card can be removed without matching on its
   *  number, which the customer may legitimately edit or duplicate. */
  id: string;
  /** Store or brand, e.g. "Tim Hortons". */
  name: string;
  /** Whatever is printed on the card or encoded in its barcode. Kept as a
   *  string: these are not numbers, and leading zeros matter. */
  number: string;
  addedAtMs: number;
}

export interface ProfileRecord {
  /** The user's email — this IS the user ID. There's no separate handle to invent or remember. */
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  /** Optional since the standard sign-up form only asks for name/email/password —
   *  older accounts created through the original 5-step wizard still have these. */
  birthMonth?: string;
  birthYear?: string;
  city?: string;
  /** Which country's currency/tax rules this account's app should use —
   *  set via the Country/Region row in Profile. Absent on accounts that
   *  predate the country switcher; they fall back to this build's own
   *  default (see DEFAULT_COUNTRY in src/config/locale.ts). */
  country?: "India" | "Canada";
  /** Contact + address fields, all optional and all added by the Profile →
   *  Personal details screen. Every account created before that screen
   *  existed simply has none of them, which is why nothing may assume they
   *  are present. `address` is the free-text "complete address" and is
   *  optional even to users who fill in everything else. */
  phone?: string;
  province?: string;
  postal?: string;
  address?: string;
  /** Loyalty/rewards cards the customer carries, kept on the profile doc
   *  rather than a collection of their own: `profiles/{email}` is already
   *  client-writable, so this needs no new Firestore rules, and the list is
   *  small and always read with the profile anyway. */
  loyaltyCards?: LoyaltyCard[];
  avyayaId: string;
  createdAtMs: number;
  /** Whatever device info is readable without a native module — see src/utils/device.ts. */
  device?: DeviceInfo;
  /** Opt-in to rotating per-transaction QR codes (Profile → "Dynamic QR").
   *  The backend (issueTransactionQr) treats this field as the gate, so a
   *  modified client can't mint tokens for an account that hasn't opted in. */
  dynamicQr?: boolean;
}

function key(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Profiles hold everything about an account EXCEPT the password — that lives
 * only in Firebase Authentication, which hashes it and never round-trips it
 * back to any client. This collection still needs locked-down Firestore
 * rules (each doc readable/writable only by its matching authenticated
 * user) before this goes anywhere near real users — see firestore.rules.
 */

export async function isUserIdAvailable(email: string): Promise<boolean> {
  if (!isFirebaseConfigured || !db) return true;
  const snap = await getDoc(doc(db, "profiles", key(email)));
  return !snap.exists();
}

/**
 * Sets up the profile of the account that is signed in. The server makes the
 * Avyaya ID, so an ID can't be reused from this phone or taken from someone
 * else. Safe to repeat: an account that has a profile gets it back.
 */
export async function createProfile(
  user: User,
  details: { firstName: string; lastName: string; device?: DeviceInfo }
): Promise<ProfileRecord> {
  const res = await fetch(CREATE_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify(details),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.profile?.avyayaId) throw new Error(json?.error ?? `createProfile ${res.status}`);
  return json.profile as ProfileRecord;
}

/** Looks a profile up by email (which is also the document key). */
export async function findProfile(identifier: string): Promise<ProfileRecord | null> {
  if (!isFirebaseConfigured || !db) return null;
  const trimmed = identifier.trim();

  const byId = await getDoc(doc(db, "profiles", key(trimmed)));
  if (byId.exists()) return byId.data() as ProfileRecord;

  const q = query(collection(db, "profiles"), where("email", "==", trimmed.toLowerCase()));
  const snap = await getDocs(q);
  if (!snap.empty) return snap.docs[0].data() as ProfileRecord;

  return null;
}

/**
 * Refreshes the device info on an existing profile — called on every app
 * launch so accounts created before device tracking existed get backfilled,
 * and so the record stays current if someone moves to a new phone.
 */
export async function updateProfileDevice(email: string, device: DeviceInfo): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "profiles", key(email)), { device });
}

/** Saves a country choice from the Profile screen's Country/Region row —
 *  stored on the account record (not just on-device) so it follows the
 *  customer if they log in on a second device, same as every other
 *  account-level setting. */
/**
 * `clearCity: true` is passed when the switched-to country doesn't include
 * the account's current city (e.g. a profile with city "Bengaluru" switching
 * to Canada) — Firestore's `updateDoc` needs an explicit `deleteField()`
 * sentinel to actually remove a field, not just omit it from the payload.
 */
export async function updateProfileCountry(email: string, country: "India" | "Canada", clearCity?: boolean): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "profiles", key(email)), clearCity ? { country, city: deleteField() } : { country });
}

/** Opt in/out of rotating per-transaction QR codes — see ProfileRecord.dynamicQr. */
export async function updateProfileDynamicQr(email: string, enabled: boolean): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "profiles", key(email)), { dynamicQr: enabled });
}

/** Fields the Personal details screen is allowed to write. Deliberately a
 *  closed list: email is the document key and avyayaId is the customer's
 *  identity, so neither is editable from a form. */
export type ProfileDetails = Pick<
  ProfileRecord,
  "firstName" | "lastName" | "phone" | "city" | "province" | "country" | "postal" | "address"
>;

/**
 * Saves the Personal details form. A field the customer cleared is REMOVED
 * from the document (deleteField) rather than written as "" — otherwise an
 * empty string later reads as "present but blank" everywhere that checks
 * `profile.phone` for existence, which is the kind of thing that silently
 * renders an empty row for the rest of the account's life.
 */
export async function updateProfileDetails(email: string, details: Partial<ProfileDetails>): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  const patch: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(details)) {
    const trimmed = typeof value === "string" ? value.trim() : value;
    patch[field] = trimmed === "" || trimmed == null ? deleteField() : trimmed;
  }
  if (!Object.keys(patch).length) return;
  await updateDoc(doc(db, "profiles", key(email)), patch);
}

/** Replaces the whole loyalty-card list — the screen always holds the full
 *  set in hand, and a whole-list write avoids arrayUnion/arrayRemove having
 *  to match an exact object shape. */
export async function updateProfileLoyaltyCards(email: string, cards: LoyaltyCard[]): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "profiles", key(email)), { loyaltyCards: cards });
}
