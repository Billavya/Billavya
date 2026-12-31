import type { CombinedInvoice } from "@/hooks/useCombinedInvoices";
import { inferLocation } from "@/utils/location";

/** Canadian receipts print the two-letter code ("Toronto, ON"); people type the name. */
const PROVINCE_CODES: Record<string, string> = {
  ontario: "ON",
  quebec: "QC",
  québec: "QC",
  "british columbia": "BC",
  alberta: "AB",
  manitoba: "MB",
  saskatchewan: "SK",
  "nova scotia": "NS",
  "new brunswick": "NB",
  "newfoundland and labrador": "NL",
  "prince edward island": "PE",
  yukon: "YT",
  "northwest territories": "NT",
  nunavut: "NU",
};

/** The place on a bill: the shop's full address (area, town, city, state,
 *  PIN/postal code), its city, and its country — e.g. typing "Bandra",
 *  "Mumbai", "Maharashtra", "Ontario" or "India" finds bills from there. */
function placeMatches(inv: CombinedInvoice, q: string): boolean {
  const address = inv.detail?.merchantAddress ?? "";
  if (address.toLowerCase().includes(q)) return true;
  if (inv.location.toLowerCase().includes(q)) return true;
  if (inv.country.toLowerCase().includes(q)) return true;
  // Old city names and spellings: "Bangalore" finds Bengaluru, "Bombay" Mumbai.
  const alias = q.length >= 3 ? inferLocation(q) : null;
  if (alias && alias === inv.location) return true;
  // A province typed in full matches its code on the receipt ("Toronto, ON").
  if (q.length >= 3) {
    for (const [name, code] of Object.entries(PROVINCE_CODES)) {
      if (name.startsWith(q) && new RegExp(`(^|[\\s,])${code}([\\s,]|$)`).test(address)) return true;
    }
  }
  return false;
}

/**
 * What the customer typed into an Amount box, as a number: "1,250.50" or
 * "$100" → 1250.5 / 100. Empty or not a number → null (no limit on that side).
 */
export function parseAmountInput(text: string): number | null {
  const t = String(text ?? "").replace(/[₹$,\s]/g, "");
  if (!t || t === "." || !/^\d*\.?\d*$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Keeps only what an amount can contain while typing: digits and one decimal point, two decimals at most. */
export function cleanAmountTyping(text: string): string {
  const t = String(text ?? "").replace(/[^\d.]/g, "");
  const [whole, ...rest] = t.split(".");
  return rest.length ? `${whole}.${rest.join("").slice(0, 2)}` : whole;
}

/** The range the two boxes mean, low to high: typed the wrong way round (500 to 100), it's read as 100–500. */
export function amountRange(min: number | null, max: number | null): { lo: number | null; hi: number | null; swapped: boolean } {
  if (min != null && max != null && min > max) return { lo: max, hi: min, swapped: true };
  return { lo: min, hi: max, swapped: false };
}

/** Is the bill's amount between `min` and `max`, both included? Either side may be null (no limit). Compared in the bill's own currency. */
export function amountInRange(amount: number, min: number | null, max: number | null): boolean {
  const { lo, hi } = amountRange(min, max);
  const a = Math.round(amount * 100) / 100;
  if (lo != null && a < lo) return false;
  if (hi != null && a > hi) return false;
  return true;
}

/** Letters and digits only, lower case: "CT-261225/083" → "ct261225083". */
const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The invoice number on the bill, matched as typed or with its separators ignored. */
function invoiceNumberMatches(invoiceNo: string | undefined, q: string): boolean {
  if (!invoiceNo) return false;
  if (invoiceNo.toLowerCase().includes(q)) return true;
  const want = compact(q);
  return want.length > 0 && compact(invoiceNo).includes(want);
}

/**
 * Does this invoice match what the customer typed into search?
 *
 * One definition of the text match, shared by the Search screen and the
 * Results screen, which used to each carry their own copy of it. (They still
 * differ on one thing on purpose: the count leaves out transferred invoices,
 * while Results lists them with a TRANSFERRED tag.)
 *
 * Matches, case-insensitively:
 *   - the store name ("tim" → Tim Hortons)
 *   - the folder name ("groc" → every Groceries invoice)
 *   - any item on the bill ("milk"), for invoices pushed from a POS, which
 *     are the only ones that carry line items
 *   - the place: town, city, state or province, PIN/postal code, country
 *   - the amount, typed the way people read it off a receipt: "8.47",
 *     "101", "12,123.63" or "$12,123.63" all work
 *   - the invoice number printed on the bill ("CT" → CT-261225-083), with
 *     dashes, slashes and spaces ignored on both sides, so "ct261225" and
 *     "CT 261225" find it too
 */
export function invoiceMatchesQuery(inv: CombinedInvoice, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;

  if (inv.store.toLowerCase().includes(q)) return true;
  if (inv.folder.toLowerCase().includes(q)) return true;
  if (invoiceNumberMatches(inv.detail?.invoiceNo, q)) return true;
  if (placeMatches(inv, q)) return true;

  const items = inv.detail?.items;
  if (items && items.some((it) => (it?.name ?? "").toLowerCase().includes(q))) return true;

  // Amounts: strip currency symbols, separators and spaces from the query,
  // and only treat it as an amount when what's left is a number. Otherwise
  // a store called "7-Eleven" would match every bill containing a 7.
  const digits = q.replace(/[₹$,\s]/g, "");
  if (/^\d+(\.\d{0,2})?$/.test(digits)) {
    if (inv.amount.toFixed(2).includes(digits)) return true;
  }

  return false;
}
