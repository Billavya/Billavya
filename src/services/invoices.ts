// From the standalone @firebase/firestore package, not the "firebase"
// wrapper's own bundled copy — see the long comment in src/config/firebase.ts
// for why mixing the two is the root cause of a real, confirmed launch crash.
import { collection, doc, onSnapshot, query, updateDoc, where } from "@firebase/firestore";
import { db, isFirebaseConfigured } from "@/config/firebase";

export interface InvoiceItem {
  name: string;
  qty: number;
  unit: number;
  variant?: string | null;
  amount?: number;
  /** POS product code, when the POS/line item actually carries one — see receiveInvoice in functions/index.js. */
  sku?: string | null;
}

/** An invoice pushed from the POS and stored in Firestore. */
export interface LiveInvoice {
  id: string;
  avyayaId: string;
  /** Which country's POS pushed this invoice — "India" or "Canada". Absent
   *  on invoices written before this field existed; treated as "India"
   *  everywhere it's read (see effectiveCountry below), since every POS
   *  before the Canada demo existed was India-only. */
  country?: string;
  folder: string;
  merchant: string;
  merchantAddress?: string;
  gstin?: string;
  date: string;
  createdAtMs: number;
  invoiceNo?: string;
  table?: string;
  orderType?: string;
  /** The Clover employee who rang up this sale, when available — see the isolated, non-blocking lookup in cloverWebhook. */
  cashier?: string | null;
  /** Set by receiveInvoice when the sale was matched to a fresh, single-use
   *  per-transaction QR token (see functions/transactionQr.js). `binding`
   *  says how strong that match was: "strict" = the token itself reached the
   *  backend; "window" = only the bare ID did, but an unused token had been
   *  issued minutes earlier. Absent on every invoice before this existed. */
  qrTokenVerified?: boolean;
  qrTokenBinding?: "strict" | "window" | null;
  /** Clover's own hosted receipt page for this exact order ("as is", the merchant's real digital copy) — set only when the POS is Clover; see receiveInvoice in functions/index.js. */
  receiptUrl?: string | null;
  items?: InvoiceItem[];
  subtotal?: number;
  tax?: number;
  discount?: number;
  /** Set by receiveInvoice when this sale redeemed an Avyaya offer — see functions/index.js. */
  discountCode?: string | null;
  /** The matched offer's own percentage — independent of `discount` (the POS's reported dollar amount), which can legitimately be 0 even when a code matched. */
  discountPct?: number | null;
  total: number;
  /** Set once this invoice has been handed off to someone else via the Transfer tab. */
  transferredTo?: string | null;
  transferredAt?: number | null;
  /** Starred from the invoice detail view. */
  favorite?: boolean;
  /** Tagged as a gift purchase — also surfaced in the Exclusive folder. */
  giftLabel?: boolean;
  /** Tagged as covered by a product warranty — also surfaced in the Exclusive folder. */
  warranty?: boolean;
  /** Catch-all Exclusive tag for anything that isn't specifically a gift or warranty item. */
  otherLabel?: boolean;
  /** Which of the customer's custom "Other" subfolders (see otherFolders.ts)
   *  this invoice is filed under, if any. `otherLabel` can be true with this
   *  left unset — an invoice tagged before subfolders existed, or filed
   *  directly without picking one — and shows up under Exclusive → Others →
   *  Unfiled in that case. */
  otherFolderId?: string | null;
  /** Set once this invoice's Split flow has been sent — your own portion, and how many people shared it in total (including you). Also surfaces it in the Exclusive/Special folder. */
  splitYourShare?: number | null;
  splitCount?: number | null;
  /** The other people it was split with (not including you) and what each owes. */
  splitPeople?: SplitParticipant[] | null;
  splitAtMs?: number | null;
}

export interface SplitParticipant {
  name: string;
  share: number;
}

/** An invoice with no `country` tag predates this field — always India. */
export function effectiveCountry(x: { country?: string }): string {
  return x.country || "India";
}

/**
 * Live-subscribe to invoices the POS has pushed for this Avyaya ID + folder,
 * in the given country. Returns an unsubscribe function. No-ops (and returns
 * []) until Firebase is configured in src/config/firebase.ts.
 *
 * Uses a single equality filter (no composite index needed); folder/country
 * filtering and date sorting are done client-side — the same test customer
 * can have an Avyaya ID linked on both the India and Canada apps, and
 * without this filter a POS push from either one would show up on both.
 */
export function subscribeInvoices(
  avyayaId: string,
  folder: string,
  country: string,
  onChange: (invoices: LiveInvoice[]) => void
): () => void {
  if (!isFirebaseConfigured || !db || !avyayaId) {
    onChange([]);
    return () => {};
  }
  const q = query(collection(db, "invoices"), where("avyayaId", "==", avyayaId));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<LiveInvoice, "id">) }))
        .filter((x) => x.folder === folder && effectiveCountry(x) === country)
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      onChange(list);
    },
    () => onChange([])
  );
}

/**
 * Live-subscribe to every invoice the POS has pushed for this Avyaya ID, in
 * the given country, across all folders — used to roll new invoices into
 * the home screen's category totals, the top summary strip, and
 * search/location filtering. See subscribeInvoices above for why the
 * country filter matters.
 */
export function subscribeAllInvoices(
  avyayaId: string,
  /** Null loads every country — the travel view keeps bills from abroad
   *  instead of hiding them; see useCombinedInvoices. */
  country: string | null,
  onChange: (invoices: LiveInvoice[]) => void
): () => void {
  if (!isFirebaseConfigured || !db || !avyayaId) {
    onChange([]);
    return () => {};
  }
  const q = query(collection(db, "invoices"), where("avyayaId", "==", avyayaId));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<LiveInvoice, "id">) }))
        .filter((x) => country == null || effectiveCountry(x) === country)
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      onChange(list);
    },
    () => onChange([])
  );
}

/**
 * Hands an invoice off to someone else — it stops counting toward this
 * profile's invoice count and totals everywhere in the app, and is shown as a
 * negative balance instead wherever it's still visible. Pass `null` to undo.
 */
export async function transferInvoice(invoiceId: string, toName: string | null): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "invoices", invoiceId), {
    transferredTo: toName,
    transferredAt: toName ? Date.now() : null,
  });
}

/** Stars or unstars an invoice from the detail view's top-right corner. */
export async function setInvoiceFavorite(invoiceId: string, favorite: boolean): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "invoices", invoiceId), { favorite });
}

/** Tags/untags an invoice as a gift purchase — also surfaces it in the Exclusive folder. */
export async function setInvoiceGift(invoiceId: string, giftLabel: boolean): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "invoices", invoiceId), { giftLabel });
}

/** Tags/untags an invoice as covered by a warranty — also surfaces it in the Exclusive folder. */
export async function setInvoiceWarranty(invoiceId: string, warranty: boolean): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "invoices", invoiceId), { warranty });
}

/** Tags/untags an invoice with the catch-all Exclusive → Others label. */
export async function setInvoiceOther(invoiceId: string, otherLabel: boolean): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "invoices", invoiceId), { otherLabel });
}

/** Files (or unfiles) an invoice into one of the customer's custom "Other"
 *  subfolders — pass null to remove it from Other entirely. Setting a
 *  folder always implies otherLabel: true; clearing it always implies
 *  otherLabel: false, so the two fields never fall out of sync. */
export async function setInvoiceOtherFolder(invoiceId: string, otherFolderId: string | null): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "invoices", invoiceId), { otherLabel: otherFolderId != null, otherFolderId });
}

/**
 * Records that this invoice's bill has been split — your own portion, and
 * how many people shared it in total (including you). This doesn't change
 * what the invoice counts as in your spend totals (you did pay the whole
 * thing) — it's purely a record, surfaced as a banner on the invoice itself
 * and cross-referenced in the Special → Split folder.
 */
export async function setInvoiceSplit(
  invoiceId: string,
  yourShare: number,
  splitCount: number,
  people: SplitParticipant[]
): Promise<void> {
  if (!isFirebaseConfigured || !db) return;
  await updateDoc(doc(db, "invoices", invoiceId), {
    splitYourShare: yourShare,
    splitCount,
    splitPeople: people,
    splitAtMs: Date.now(),
  });
}
