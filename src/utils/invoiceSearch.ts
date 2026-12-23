import type { CombinedInvoice } from "@/hooks/useCombinedInvoices";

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
 *   - the amount, typed the way people read it off a receipt: "8.47",
 *     "101", "12,123.63" or "$12,123.63" all work
 */
export function invoiceMatchesQuery(inv: CombinedInvoice, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;

  if (inv.store.toLowerCase().includes(q)) return true;
  if (inv.folder.toLowerCase().includes(q)) return true;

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
