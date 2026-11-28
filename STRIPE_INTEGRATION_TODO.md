# Stripe Checkout Integration — TODO

This is the single source of truth for what's left to do. Scenario detected: **B** (no existing Stripe Checkout Session call anywhere in the codebase) — a new endpoint was added rather than modifying anything existing.

## Values to Replace

Almost everything here uses real values already — the campaign pricing came from your actual rate card (`Campaign requirements-2.xlsx`, Sheet2), not a placeholder. What's left is operational setup, plus one thing worth a second look.

**Files containing placeholders / setup items:**
- [functions/index.js](functions/index.js)

| Field | Current Value | What to Set |
|-------|---------------|--------------|
| `STRIPE_SECRET_KEY` (secret) | unset — deploy blocked on this | Run `firebase functions:secrets:set STRIPE_SECRET_KEY` from `functions/` in your own terminal and paste your `sk_test_...` key when prompted. |
| `STRIPE_WEBHOOK_SECRET` (secret) | unset — deploy blocked on this | In the Stripe Dashboard → Developers → Webhooks → Add endpoint, pointing at `https://us-central1-letsgetdirty.cloudfunctions.net/stripeWebhook`, subscribed to `checkout.session.completed`. Stripe shows you a `whsec_...` signing secret — set it with `firebase functions:secrets:set STRIPE_WEBHOOK_SECRET`. |
| `integration_identifier` / `origin_context` | `"hosted_mobile_app_0001"` / `"mobile_app"` | These two `fixed_by_ui` values from your Checkout Studio config read as mobile-app-flavored for what's actually a web page (`campaign-restaurant`/`campaign-groceries`). Used exactly as specified since `fixed_by_ui` values are authoritative — but worth confirming with whoever set up the Checkout Studio session that this was intentional, since a web-flavored identifier/context may be more accurate if this config was generated for a different integration. |

**Not a placeholder, just worth knowing:** `success_url`/`cancel_url` aren't hardcoded — they're built from `returnUrl`, which each campaign page sends as its own `window.location.origin + pathname`. This means it already works correctly in dev, staging, or prod without any swap, and automatically covers any future per-vertical campaign page that adopts the same pattern.

## Configured Parameters

These were set exactly as specified in your Field Intents (`fixed_by_ui`), applied in the one Checkout Session creation call.

**Files containing these parameters:**
- [functions/index.js](functions/index.js)

| Parameter | Value |
|-----------|-------|
| `ui_mode` | `hosted_page` (Stripe SDK installed is 23.1.0, well above the 21.0.0 threshold — confirmed, not guessed) |
| `mode` | `payment` — one-time charge, matching the business model (pay once per campaign launch, not a subscription). `payment_method_collection` was therefore omitted per the spec's own rule 8 (only included when `mode` is `"subscription"`). |
| `billing_address_collection` | `auto` |
| `phone_number_collection` | `{ enabled: false }` |
| `automatic_tax` | `{ enabled: false }` |
| `allow_promotion_codes` | `false` |
| `submit_type` | `auto` |

## Real pricing (not a placeholder)

Sourced from `Campaign requirements-2.xlsx`, Sheet2 ("Pricing per parameter"), cross-checked against Sheet1's full Basic/Standard/Premium breakdown — **flat ₹20 per selected targeting criterion**, no base fee, no discount-depth component, applied identically across all 11 currently-live criteria regardless of tier, and applied the same way to both `campaign-restaurant` and `campaign-groceries` since no category-specific pricing exists anywhere in the provided sheets. (Sheet1's 12th row, marked "Phase2", has no price and isn't a selectable criterion in either app yet — nothing to charge for it.)

Computed server-side in `computeCampaignPriceCents()` — never trust a client-submitted amount — and passed to Stripe as an inline `price_data` line item (not a Stripe Dashboard Price ID), since the amount is dynamic per campaign rather than a fixed catalog item.

## Setup and next steps

**Environment / secrets** — see the table above. Nothing else needs a `.env` file; this project already keeps all secrets in Firebase Secret Manager via `defineSecret`, same pattern as the existing `CLOVER_APP_SECRET`/`SQUARE_SIGNATURE_KEY`.

**Dependencies** — `stripe` (23.1.0) was added to `functions/package.json` and installed.

**New/changed files:**
- `functions/index.js` — added `createCampaignCheckout` (creates the Checkout Session) and `stripeWebhook` (writes the actual `campaigns` doc on `checkout.session.completed`).
- `campaign-restaurant/index.html`, `campaign-groceries/index.html` — the launch button now calls `createCampaignCheckout` and redirects to Stripe instead of writing to Firestore directly; a return-trip handler shows a success/cancel banner.
- `firestore.rules` — `campaigns.allow create` changed from `true` to `false`, since campaign creation only ever happens server-side now (a real tightening, not a stopgap).

**How the integration works:**
1. Merchant configures a campaign as before, clicks Submit.
2. The page POSTs the campaign payload to `createCampaignCheckout`, which computes the price and creates a Stripe Checkout Session with the full payload riding along as `metadata`.
3. Merchant is redirected to Stripe's hosted Checkout page and pays.
4. Stripe calls `stripeWebhook` with `checkout.session.completed`; only then does the `campaigns` doc actually get written to Firestore, with `paid: true` and the Stripe session ID attached.
5. Merchant is redirected back to the campaign page (`?stripe=success`), sees a confirmation banner, and (if payment succeeded) their summary email draft opens the same way it always did.

**Testing:** use Stripe's test card `4242 4242 4242 4242`, any future expiry, any CVC, any postal code. Stripe Dashboard is in test mode as long as `STRIPE_SECRET_KEY` is an `sk_test_...` key.

**Resources:** https://support.stripe.com · https://docs.stripe.com/mcp
