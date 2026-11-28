# Offer & Default-Activation Fixes — TODO

Noted 2026-11-27 from a code audit of default offer activation and merchant guardrails.
Nothing below has been changed yet. Start with item 1.

> **Before starting, ask the owner:**
> 1. Should an offer that the POS did not actually discount stay unspent (recommended), or be marked "seen but not applied"?
> 2. When several offers qualify, should the winner be the biggest rupee discount for the customer (recommended), or a merchant-chosen priority?
> 3. Do the web POS pages (pos-web, pos-web-grocery, pos-merchants/*) stay in use, or are they demo-only now that Clover/Square/API integrations exist?

---

## 1. ✅ DONE (2026-11-27, not yet deployed) — offer burning in `receiveInvoice` (API)

Fixed in `functions/index.js` + new `functions/offerEligibility.js`; unit tests in
`functions/offerEligibility.test.js` (`node --test functions/offerEligibility.test.js`).
Auto-redeem now needs POS `discount > 0` and a real eligible offer; picks the offer closest to the
POS discount; redemption happens inside the invoice transaction (duplicates can't spend a second
offer). Explicit codes now also must belong to this merchant and not be expired at sale time.
Deploy with `firebase deploy --only functions:receiveInvoice`.

Original notes:

**Where:** `functions/index.js`, `exports.receiveInvoice`, the auto-detect branch (~lines 441–453).

**Bug:** when the POS sends no `discountCode`, the function picks the best active offer and sets `redeemedAtMs` even if:
- the POS reported `discount = 0` (customer paid full price), or
- the offer's category rule doesn't match the bill (e.g. "20% off desserts" on a bill with no desserts).

The customer's offer is used up without any discount being given.

**Fix plan:**
- Only auto-redeem when the POS-reported `discount > 0`.
- Evaluate eligibility with the same rules as the POS/app (min spend, category / free-item match, `capAmount`) — port `evaluateOfferEligibility` from `src/utils/offerEligibility.ts` into `functions/` (or a shared module) so all three agree.
- Pick the offer whose computed rupee value best matches the POS `discount`, not the highest `pct`.
- If nothing matches, leave every offer unredeemed.
- Do the redeem inside a transaction (check `redeemedAtMs` is still null) so two simultaneous bills can't spend the same offer.
- Add tests next to `scripts/test-campaign-submission-endpoints.mjs`: discount 0, category mismatch, two offers, concurrent calls.

## 2. ✅ DONE with item 1 — Best-offer choice disagrees across systems (API)
`functions/index.js:447` chooses by highest percentage; POS (`bestOffer()`) and app (`bestEligibleOffer()`) choose by actual rupee value after `capAmount`. Covered by the shared-eligibility change in item 1.

## 3. "Undo activation" has no effect server-side (mobile app + API)
- App: `src/components/OfferDetailModal.tsx` still shows Activate / Undo, but portal offers are pushed with `activated: true` and the server ignores `activated`.
- Decide: either the server respects `activated === false` as the customer's opt-out, or replace the buttons with an app-wide **"Apply best offer automatically"** setting (Profile → Settings) that the server checks.

## 4. Web POS blocked by `firestore.rules` once deployed (POS pages + API)
- `firestore.rules:79` lets only the signed-in owner read offers; updates allow only `activated`/`activatedAtMs`. The web POS never signs in, so it would read no offers and its `redeemedAtMs` write fails silently (`.catch(() => {})`).
- Fix: web POS pages call `lookupOffers` and `receiveInvoice` (API-key authenticated) instead of reading/writing Firestore directly. Files: `pos-web/index.html`, `pos-web-grocery/index.html`, `pos-merchants/*/index.html`.

## 5. Anyone can create offers (rules + merchant website + API)
- `firestore.rules:83` has `allow create: if true`.
- Move `pushOffers()` (`merchant-portal/index.html` ~line 1904) into a Cloud Function (e.g. run after `stripeWebhook` confirms payment), then set offers `create: false`.

## 6. Tier campaigns use only the first criterion's discount (merchant website)
`merchant-portal/index.html:1907-1909` — `pct` and `capAmount` come from `selectedCriteria[0]` for every matched customer. Carry each customer's matching criterion's own pct/cap (simple mode already does this).

## 7. Missing merchant guardrails (merchant website + API)
- **Monthly budget cap** — total discount ₹ or max redemptions per campaign; auto-pause when reached. Input in the portal campaign builder, enforced in `receiveInvoice`.
- **Per-customer frequency cap across campaigns** — e.g. max 1 redemption per customer per merchant per week. Enforced in `receiveInvoice` and `lookupOffers`.

## 8. Customer side (mobile app)
- Show the applied offer on the invoice ("₹60 off — 10% Dessert Week, applied automatically").
- Build Notifications (currently a placeholder in Profile) — one alert per relevant offer.
- DPDP: explicit opt-in "Show me offers based on my bills" at sign-up, with an off switch.

---

### Where each fix lives
| Area | Items |
|---|---|
| APIs (`functions/index.js`) | 1, 2, 3, 4, 5, 7 |
| Merchant website (`merchant-portal/`) | 5, 6, 7 |
| Web POS pages (`pos-web*`, `pos-merchants/`) | 4 |
| Mobile app (`src/`) | 3, 8 |
| Security rules (`firestore.rules`) | 4, 5 |
