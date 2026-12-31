/**
 * POS invoice-intake + offer-lookup API — the real backend endpoints
 * referenced in discussion but never built: a POS integration (whether a
 * local agent, a POS vendor's own webhook, or a direct call) talks to these,
 * and they read/write the same `invoices`/`offers` collections the app
 * already reads live via onSnapshot. No other Firebase product in this repo
 * needed a server; these are the operations that genuinely do, because an
 * external, semi-trusted system is the one calling them — unlike the app
 * itself or the merchant portal, which call Firestore directly as a
 * logged-in/known party.
 *
 * Auth (both endpoints): Authorization: Bearer <merchant's apiKey> — looked
 * up against the `merchants` collection. See scripts/generate-pos-api-key.mjs
 * to mint a key.
 *
 * ---- exports.lookupOffers ----
 * The "show the promo code at the counter" endpoint: given a customer's
 * avyayaId, returns every active (unredeemed, unexpired) offer this
 * merchant has pushed to them, each with its redeemable `code`. Meant to be
 * called the moment a customer shows their Avyaya ID — before the sale is
 * even finalized — so the cashier can see and apply a code manually if the
 * POS itself doesn't pass discountCode through to receiveInvoice.
 *
 * ---- exports.receiveInvoice ----
 * Writes one invoice. Accepts the POS's own invoiceNo, merchantName (cross-
 * checked against the authenticated account; a mismatch is rejected — the
 * body can self-report who it is, but can't impersonate a different
 * business), merchantAddress (NOT cross-checked, so one key can serve
 * multiple branch addresses for a chain), and transactionTime (drives
 * createdAtMs/date — the actual sale time, not whenever this endpoint
 * happens to receive the call). Country, folder/category, and GSTIN are
 * still pulled from the authenticated merchant record, not the body —
 * those determine which app-side query scope the invoice lands in.
 *
 * discountCode (optional): if given, redeems that specific offer for this
 * avyayaId. If OMITTED, the function auto-detects the best still-active
 * offer for this (avyayaId, merchant) pair and redeems that instead — the
 * auto-activation + auto-detection flow requested alongside this — subject
 * to the offer's own minSpend condition if it has one (an offer born from a
 * "spent more than ___" criterion only auto-applies to an invoice that
 * itself clears that threshold; every other criterion type was already
 * validated against the customer's history at campaign-push time, so no
 * further per-invoice condition applies). Either way, this only ever marks
 * an offer REDEEMED for tracking — it never recomputes the invoice's own
 * total. The actual discount is still the POS's own number (via its
 * `discount` field); auto-detecting here only prevents double-discounting
 * by leaving the money to whichever system the cashier actually used.
 *
 * loyaltyPoints (optional): stored on the invoice as given, AND atomically
 * accrued into a real running balance — loyaltyPoints/{avyayaId}__{merchant
 * slug}, with an append-only `entries` subcollection underneath recording
 * one entry per invoice (points, invoiceId, invoiceNo, createdAtMs). The
 * invoice write and the balance/entry writes happen in one runTransaction,
 * so a sale is never half-recorded. There is still no redemption/spend
 * flow — this is accrual only, surfaced read-only via lookupLoyalty below.
 *
 * ---- exports.lookupLoyalty ----
 * Mirrors lookupOffers: given a customer's avyayaId, returns their current
 * points balance at this merchant (0 if they have never accrued any here).
 * Read-only — there is no endpoint that spends/redeems points yet.
 *
 * Deployment note: Cloud Functions require the Firebase project to be on
 * the Blaze (pay-as-you-go) plan — this project is currently on Spark. The
 * Blaze plan still has a large free monthly invocation quota; these
 * functions cost nothing until real volume passes it. Test locally first
 * with the Firebase emulator (`firebase emulators:start --only functions`),
 * which needs no plan upgrade at all.
 */
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentCreated, onDocumentWritten } = require("firebase-functions/v2/firestore");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");
const Stripe = require("stripe");
const { buildReceiptPdfBuffer } = require("./receiptPdf");
const { buildCampaignInvoicePdfBuffer } = require("./campaignInvoicePdf");
const { encodeToken, decodeToken, ATTESTATION_TTL_MS } = require("./bookingAttestation");
const { issueTransactionToken, verifyTransactionToken, findTransactionToken, isAlias } = require("./transactionQr");
const { selectOfferToRedeem } = require("./offerEligibility");
const { merchantCountry, signupCountry } = require("./merchantCountry");
const {
  hashPassword: hashMerchantPassword,
  verifyPassword: verifyMerchantPassword,
  passwordProblem: merchantPasswordProblem,
} = require("./merchantAuth");
const { planAttempt: planSignInAttempt, waitMessage: signInWaitMessage } = require("./signInThrottle");
const { readPlan, pricedCount, chooseAudience, buildOffer, merchantTimeZone, zoneClock } = require("./campaignAudience");
const { merchantHistory } = require("./merchantHistory");
const { orderLines, campaignSummary, subscriptionSummary, campaignSummaryPdf } = require("./campaignSummary");
const subscription = require("./subscription");
const { newProfileId, profileFields } = require("./profileId");
const { planRedemption, explain: explainRedemption } = require("./loyaltyRedemption");
const { newCharge: newPendingCharge, applyEvent: applyChargeEvent,
        effectiveState: effectiveChargeState, tillInstruction } = require("./pendingCharge");

// One HMAC key for every short-lived token this backend signs (per-transaction
// QR codes, booking attestations). Lives in Secret Manager only — see
// transactionQr.js / bookingAttestation.js for why nothing is hardcoded.
const QR_SIGNING_KEY = defineSecret("QR_SIGNING_KEY");

admin.initializeApp();
const db = admin.firestore();

const AVYAYA_ID_RE = /^(AVY|SNB)-[A-Z0-9]{4}-[A-Z0-9]{4}$/i;

function badRequest(res, status, error) {
  res.status(status).json({ success: false, error });
}

/** Shared by both endpoints — resolves the API key to a merchant record, or writes the appropriate error response itself and returns null. */
async function authenticateMerchant(req, res) {
  const authHeader = req.get("Authorization") || "";
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!bearerMatch) {
    badRequest(res, 401, "Missing 'Authorization: Bearer <apiKey>' header.");
    return null;
  }
  const apiKey = bearerMatch[1].trim();
  if (!apiKey) {
    badRequest(res, 401, "Empty API key.");
    return null;
  }
  try {
    const merchantSnap = await db.collection("merchants").where("apiKey", "==", apiKey).limit(1).get();
    if (merchantSnap.empty) {
      badRequest(res, 401, "Invalid API key.");
      return null;
    }
    return merchantSnap.docs[0].data();
  } catch (e) {
    console.error("merchant lookup failed", e);
    badRequest(res, 500, "Could not verify API key.");
    return null;
  }
}

function normalizeAvyayaId(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  return AVYAYA_ID_RE.test(s) ? s.toUpperCase() : null;
}

/**
 * Deterministic doc id for a (customer, merchant) loyalty balance — same
 * (avyayaId, merchant) scoping fetchActiveOffers already uses for offers, so
 * points are per-business, not a single pooled balance across every
 * merchant a customer has ever bought from. A plain query-by-fields doc
 * would also work, but a deterministic id lets receiveInvoice read-then-
 * write the balance inside one runTransaction without a transactional query.
 */
function loyaltyDocId(avyayaId, merchant) {
  const merchantSlug = String(merchant || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-+|-+$)/g, "");
  return `${avyayaId}__${merchantSlug}`;
}

// Deterministic invoice doc ID — (merchant, invoiceNo) together are what
// actually identify "already processed this sale," same pair the old
// query-then-write duplicate check compared on. Using them as the DOCUMENT
// ID itself (instead of a random auto-ID with a separate racy pre-check)
// lets Firestore's own .create() do the deduplication atomically: two
// concurrent webhook deliveries for the same order now genuinely cannot
// both succeed, no matter how close together they land. Confirmed root
// cause of 4 duplicate invoices for one real sale (2026-11-04) — Clover
// redelivers the same order event multiple times in quick succession, and
// the old check-then-set had a real window for more than one of those to
// pass the check before the first one finished writing.
function invoiceDocId(merchant, invoiceNo) {
  const merchantSlug = String(merchant || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-+|-+$)/g, "");
  const invoiceSlug = String(invoiceNo || "")
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/(^-+|-+$)/g, "");
  return `${merchantSlug}__${invoiceSlug}`;
}

/** Every still-active (unredeemed, unexpired) offer this merchant has pushed to this avyayaId, newest first. */
async function fetchActiveOffers(avyayaId, businessName) {
  const snap = await db.collection("offers").where("avyayaId", "==", avyayaId).where("merchant", "==", businessName).get();
  const now = Date.now();
  return snap.docs
    .map((d) => ({ ref: d.ref, ...d.data() }))
    .filter((o) => !o.redeemedAtMs && (!o.expiresAtMs || o.expiresAtMs > now))
    .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
}

function pctNumber(pctStr) {
  const n = Number(String(pctStr || "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

// Confirmed bug, not a guess: toLocaleDateString/toLocaleTimeString with no
// `timeZone` option fall back to the executing server's default — Google
// Cloud Functions' Node.js runtime defaults to UTC, not the merchant's local
// time, which silently mislabeled every invoice's displayed date/time by
// several hours (verified against two real invoices on 2026-10-26). Always
// pass an explicit IANA zone derived from the merchant's own country instead
// of the server's default.
function countryTimeZone(country) {
  const zones = { India: "Asia/Kolkata", Canada: "America/Toronto" };
  return zones[country] || "America/Toronto";
}

// =============================================================================
// GET/POST /lookupOffers — "show the promo code at the counter"
// =============================================================================
exports.lookupOffers = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") {
    return badRequest(res, 405, "Only GET or POST is supported.");
  }

  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return; // response already sent

  const raw = req.method === "GET" ? req.query.avyayaId : req.body && req.body.avyayaId;
  const scannedId = normalizeAvyayaId(raw);
  if (!scannedId) {
    return badRequest(res, 422, "avyayaId is required and must look like AVY-XXXX-XXXX.");
  }
  // Read-only: a dynamic QR's alias is resolved but NOT spent here — only
  // receiveInvoice consumes it, so looking up offers never burns the code.
  const avyayaId = (await resolveAlias(scannedId)).avyayaId;

  try {
    const active = await fetchActiveOffers(avyayaId, merchantDoc.businessName || "");
    return res.status(200).json({
      success: true,
      avyayaId,
      offers: active.map((o) => ({
        code: o.code || null,
        pct: o.pct,
        desc: o.desc,
        capAmount: o.capAmount,
        minSpend: o.minSpend || null,
        exp: o.exp,
      })),
    });
  } catch (e) {
    console.error("offer lookup failed", e);
    return badRequest(res, 500, "Could not look up offers.");
  }
});

// =============================================================================
// POST /receiveInvoice
// =============================================================================
// ---- Rotating-QR alias resolution -------------------------------------
// A dynamic QR carries an ALIAS (AVY-0XXX-XXXX) instead of the customer's
// real ID — see transactionQr.js. Everything downstream (offers, loyalty,
// invoices) needs the real avyayaId, so each entry point resolves first.
// Resolution is deliberately tolerant: an unknown or expired alias falls
// through as "not an alias", so nothing that works today can start failing.
async function resolveAlias(maybeAlias) {
  if (!isAlias(maybeAlias)) return { avyayaId: maybeAlias, wasAlias: false, record: null };
  try {
    const snap = await db.collection("transactionQrActive").doc(maybeAlias.toUpperCase()).get();
    if (!snap.exists) return { avyayaId: maybeAlias, wasAlias: true, record: null, reason: "unknown_alias" };
    const rec = snap.data();
    if (rec.expiresAtMs && rec.expiresAtMs < Date.now()) {
      return { avyayaId: rec.avyayaId, wasAlias: true, record: rec, reason: "expired" };
    }
    return { avyayaId: rec.avyayaId, wasAlias: true, record: rec, ref: snap.ref };
  } catch (e) {
    console.error(`Alias resolution failed for ${maybeAlias} (non-fatal):`, e);
    return { avyayaId: maybeAlias, wasAlias: true, record: null, reason: "error" };
  }
}

// Per-transaction QR check — server-authoritative and non-fatal. A dynamic
// code proves itself two independent ways: the alias must be one this
// backend issued and not yet spent (single-use), and the signed token (when
// a v1.9+ Flex forwards it) must verify against that same alias. Either on
// its own is "strict"; neither means the sale simply isn't marked.
async function evaluateTransactionQr(resolved, qrToken, key) {
  try {
    if (!resolved.wasAlias) return { verified: false, binding: null, reason: "static_id" };
    if (!resolved.record) return { verified: false, binding: null, reason: resolved.reason || "unknown_alias" };
    if (resolved.reason === "expired") return { verified: false, binding: null, reason: "expired" };

    const alias = resolved.record.alias;
    if (qrToken) {
      const v = verifyTransactionToken(key, alias, qrToken);
      if (!v.ok) return { verified: false, binding: null, reason: `token_${v.reason}` };
      if (v.nonce !== resolved.record.nonce) return { verified: false, binding: null, reason: "token_not_current" };
    }
    // Spend it. Already-spent still resolves (so a duplicate webhook for the
    // same sale isn't rejected) but is reported honestly as a replay.
    if (resolved.record.usedAtMs) return { verified: true, binding: "strict", reason: "replay", alias };
    if (resolved.ref) await resolved.ref.update({ usedAtMs: Date.now() });
    return { verified: true, binding: "strict", alias };
  } catch (e) {
    console.error("Transaction QR check failed (non-fatal):", e);
    return { verified: false, binding: null, reason: "error" };
  }
}

exports.receiveInvoice = onRequest({ cors: true, secrets: [QR_SIGNING_KEY] }, async (req, res) => {
  if (req.method !== "POST") {
    return badRequest(res, 405, "Only POST is supported.");
  }

  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return; // response already sent

  // The merchant's country decides this bill's currency, tax label and time
  // zone. A merchant record without one used to fall back to India silently,
  // so a Canadian shop's dollars would have been shown as rupees. Refuse
  // instead, loudly, so it gets fixed.
  const invoiceCountry = merchantCountry(merchantDoc);
  if (!invoiceCountry) {
    console.error(`receiveInvoice refused: merchant "${merchantDoc.businessName}" has no supported country (${JSON.stringify(merchantDoc.country)}).`);
    return badRequest(res, 422, "This merchant account has no country set, so the bill's currency can't be decided. Contact GiN support to fix the account.");
  }

  // ---- Validate the request body ----
  const body = req.body || {};
  const scannedId = normalizeAvyayaId(body.avyayaId);
  if (!scannedId) {
    return badRequest(res, 422, "avyayaId is required and must look like AVY-XXXX-XXXX.");
  }
  // A dynamic QR sends a rotating alias here, never the real ID.
  const resolvedQr = await resolveAlias(scannedId);
  const avyayaId = resolvedQr.avyayaId;

  const items = body.items;
  if (!Array.isArray(items) || items.length === 0) {
    return badRequest(res, 422, "items must be a non-empty array of { name, qty, unit }.");
  }
  const normalizedItems = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it.name !== "string" || !it.name.trim()) {
      return badRequest(res, 422, `items[${i}].name is required.`);
    }
    if (typeof it.qty !== "number" || !(it.qty > 0)) {
      return badRequest(res, 422, `items[${i}].qty must be a positive number.`);
    }
    if (typeof it.unit !== "number" || it.unit < 0) {
      return badRequest(res, 422, `items[${i}].unit must be a non-negative number.`);
    }
    normalizedItems.push({
      name: it.name.trim(),
      variant: it.variant ? String(it.variant) : null,
      qty: it.qty,
      unit: it.unit,
      amount: Math.round(it.qty * it.unit * 100) / 100,
      // Optional: lets a POS tag each line with its own menu category/aisle
      // (e.g. "Desserts", "Dairy & Eggs") so the campaign builder's category
      // criteria can match exactly instead of guessing from item-name
      // keywords — see itemsText()/hasKeywordMatch() in merchant-portal/index.html.
      category: it.category && typeof it.category === "string" && it.category.trim() ? it.category.trim() : null,
      // Optional pass-through — populated by cloverWebhook when the line
      // item is linked to an Inventory item that has one; null from Square
      // today (its line items never carry a SKU — see the long comment in
      // squareWebhook) and from any ad-hoc/manually-typed line item on
      // either POS. Never required, never fabricated.
      sku: it.sku && typeof it.sku === "string" && it.sku.trim() ? it.sku.trim() : null,
    });
  }

  const discount = typeof body.discount === "number" && body.discount >= 0 ? body.discount : 0;
  const tax = typeof body.tax === "number" && body.tax >= 0 ? body.tax : 0;
  const orderType = typeof body.orderType === "string" && body.orderType.trim() ? body.orderType.trim() : "Walk-in";
  const table = typeof body.table === "string" && body.table.trim() ? body.table.trim() : null;
  const cashier = typeof body.cashier === "string" && body.cashier.trim() ? body.cashier.trim() : null;
  // Only ever set by cloverWebhook, for building a link back to Clover's own
  // hosted receipt page (see receiptUrl below) — never required, never set by any other caller.
  const cloverMerchantId =
    typeof body.cloverMerchantId === "string" && body.cloverMerchantId.trim() ? body.cloverMerchantId.trim() : null;

  const invoiceNo = typeof body.invoiceNo === "string" ? body.invoiceNo.trim() : "";
  if (!invoiceNo) {
    return badRequest(res, 422, "invoiceNo is required.");
  }

  const merchantName = typeof body.merchantName === "string" ? body.merchantName.trim() : "";
  if (!merchantName) {
    return badRequest(res, 422, "merchantName is required.");
  }
  const accountName = String(merchantDoc.businessName || "").trim();
  if (merchantName.toLowerCase() !== accountName.toLowerCase()) {
    return badRequest(
      res,
      403,
      `merchantName "${merchantName}" doesn't match the business this API key belongs to ("${accountName}").`
    );
  }

  const merchantAddress = typeof body.merchantAddress === "string" ? body.merchantAddress.trim() : "";
  if (!merchantAddress) {
    return badRequest(res, 422, "merchantAddress is required.");
  }
  // Live-fetched from Clover (GST/HST/VAT business number) by cloverWebhook,
  // when it can find one — see extractCloverTaxId() there. Takes priority
  // over the merchant doc's own manually-entered gstin so a Clover-connected
  // merchant's real, current tax number always wins over a stale manual
  // entry; falls back to that manual field for every other POS/caller.
  const merchantTaxId = typeof body.merchantTaxId === "string" && body.merchantTaxId.trim() ? body.merchantTaxId.trim() : null;

  const transactionTimeRaw = body.transactionTime;
  if (typeof transactionTimeRaw !== "string" || !transactionTimeRaw.trim()) {
    return badRequest(res, 422, "transactionTime is required — an ISO 8601 timestamp, e.g. \"2026-10-12T16:01:00-05:00\".");
  }
  const transactionDate = new Date(transactionTimeRaw);
  if (Number.isNaN(transactionDate.getTime())) {
    return badRequest(res, 422, "transactionTime must be a valid ISO 8601 timestamp.");
  }
  const createdAtMs = transactionDate.getTime();

  const explicitDiscountCode = typeof body.discountCode === "string" && body.discountCode.trim() ? body.discountCode.trim() : null;
  const loyaltyPoints = typeof body.loyaltyPoints === "number" && body.loyaltyPoints >= 0 ? body.loyaltyPoints : null;

  // ---- Confirm the customer actually exists — don't write invoices against a made-up ID ----
  try {
    const profileSnap = await db.collection("profiles").where("avyayaId", "==", avyayaId).limit(1).get();
    if (profileSnap.empty) return badRequest(res, 404, "No Avyaya customer found with that ID.");
  } catch (e) {
    console.error("profile lookup failed", e);
    return badRequest(res, 500, "Could not verify avyayaId.");
  }

  // ---- Compute totals server-side — an external caller's own total is never trusted ----
  const subtotal = Math.round(normalizedItems.reduce((s, it) => s + it.amount, 0) * 100) / 100;
  const total = Math.round((subtotal - discount + tax) * 100) / 100;

  // ---- Resolve which offer (if any) this sale redeems ----
  // Explicit discountCode: matched on {code, avyayaId} together, since a
  // code is shared by every customer one campaign run matched (format:
  // AVY-<merchant>-<campaign#>-<monthyear>-<week>-<category>-<criterion>,
  // see generateDiscountCode() in merchant-portal/index.html) — it was never
  // meant to be unique per offer document, so it can't be looked up as one.
  // No code given: auto-detect which offer the POS applied — but ONLY when
  // the POS actually reported a discount, and only an offer that genuinely
  // applies to this bill under the same rules the app and web POS use (min
  // spend, category/free-item match, capAmount). The winner is the offer
  // whose value is closest to the POS's own discount. See
  // selectOfferToRedeem() in offerEligibility.js. Before this, any eligible-
  // looking offer was marked redeemed even on a full-price sale ("offer
  // burning"): the customer lost the offer without getting the discount.
  //
  // This only CHOOSES the offer here; marking it redeemed happens inside the
  // same transaction that creates the invoice (below), so a redelivered
  // webhook for an already-recorded sale can't spend a second offer, and two
  // concurrent sales can't both spend the same one.
  let offerToRedeemRef = null;
  try {
    if (explicitDiscountCode) {
      const offerSnap = await db
        .collection("offers")
        .where("code", "==", explicitDiscountCode)
        .where("avyayaId", "==", avyayaId)
        .limit(1)
        .get();
      if (!offerSnap.empty) {
        const matched = offerSnap.docs[0];
        const o = matched.data();
        const sameMerchant = String(o.merchant || "").trim().toLowerCase() === merchantName.toLowerCase();
        const notExpired = !o.expiresAtMs || o.expiresAtMs >= createdAtMs;
        if (!o.redeemedAtMs && sameMerchant && notExpired) offerToRedeemRef = matched.ref;
      }
    } else {
      const active = await fetchActiveOffers(avyayaId, merchantName);
      const pick = selectOfferToRedeem({
        offers: active,
        merchantName,
        items: normalizedItems,
        subtotal,
        posDiscount: discount,
        saleTimeMs: createdAtMs,
        country: invoiceCountry,
      });
      if (pick) offerToRedeemRef = pick.offer.ref;
    }
  } catch (e) {
    console.error("offer redemption lookup failed", e);
    // Non-fatal either way — the sale still genuinely happened; fall through and save the invoice regardless.
  }
  // Set inside the transaction below, from what it actually committed.
  let discountCodeApplied = false;
  let appliedDiscountCode = explicitDiscountCode;

  const qrToken = typeof body.qrToken === "string" && body.qrToken.trim() ? body.qrToken.trim() : null;
  const qr = await evaluateTransactionQr(resolvedQr, qrToken, QR_SIGNING_KEY.value());
  console.log(`Invoice ${invoiceNo} for ${avyayaId}: dynamic QR ${qr.verified ? `verified (${qr.binding}${qr.reason ? ", " + qr.reason : ""}, alias ${qr.alias})` : `not matched (${qr.reason})`}`);

  // invoiceCountry: from the merchant record (checked at the top) — never the caller's to set.
  const invoiceTimeZone = countryTimeZone(invoiceCountry);

  const record = {
    avyayaId,
    country: invoiceCountry,
    folder: merchantDoc.category || "Food", // still server-derived, same reason
    merchant: merchantName,
    merchantAddress,
    gstin: merchantTaxId || merchantDoc.gstin || null,
    date:
      transactionDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: invoiceTimeZone }) +
      " · " +
      transactionDate.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: invoiceTimeZone }),
    createdAtMs,
    invoiceNo,
    table,
    orderType,
    cashier,
    qrTokenVerified: qr.verified,
    qrTokenBinding: qr.binding,
    // Clover's own hosted receipt page for this exact order — "as is", the
    // merchant's real digital copy, not Avyaya's reconstructed view. Only
    // ever buildable when cloverWebhook passed a cloverMerchantId; null for
    // every other POS/caller until each gets its own equivalent.
    receiptUrl: cloverMerchantId ? `${CLOVER_AUTHORIZE_BASE}/r/${encodeURIComponent(invoiceNo)}?merchantUuid=${encodeURIComponent(cloverMerchantId)}` : null,
    items: normalizedItems, // a real array — see the long comment on itemsText() in merchant-portal/index.html for why this matters
    subtotal,
    discount,
    tax,
    total,
    // discountCode / discountPct are filled in by the transaction below,
    // from the offer it actually redeemed (if any).
    discountCode: explicitDiscountCode,
    discountPct: null,
    loyaltyPoints,
  };

  // ---- Write the invoice (deterministic ID, atomic .create() — see
  // invoiceDocId above for why), and accrue loyalty points alongside it in
  // the same transaction when there are any ----
  // loyaltyPoints was accepted-but-unused before this pass (see the module
  // comment at the top of this file) — this is the real ledger: a running
  // balance doc (loyaltyPoints/{avyayaId}__{merchantSlug}) plus an append-
  // only `entries` subcollection underneath it, one entry per invoice, so the
  // balance is never the only record of how it got there. Both the invoice
  // and the points move in one transaction — a sale is never half-recorded
  // (invoice saved, points lost, or vice versa) — and tx.create() means a
  // second concurrent delivery for the same (merchant, invoiceNo) aborts
  // the whole transaction, points included, instead of only deduping the
  // invoice and still double-accruing loyalty points.
  //
  // The chosen offer (if any) is redeemed in this same transaction: it is
  // re-read here and only marked redeemed if it is still unredeemed, and a
  // duplicate delivery (tx.create fails) rolls the redemption back too.
  const invoiceRef = db.collection("invoices").doc(invoiceDocId(merchantName, invoiceNo));
  const hasPoints = !!(loyaltyPoints && loyaltyPoints > 0);
  const balanceRef = hasPoints ? db.collection("loyaltyPoints").doc(loyaltyDocId(avyayaId, merchantName)) : null;
  const entryRef = balanceRef ? balanceRef.collection("entries").doc() : null;
  try {
    await db.runTransaction(async (tx) => {
      // Reads first (Firestore requires all reads before any write).
      const offerSnap = offerToRedeemRef ? await tx.get(offerToRedeemRef) : null;
      const balanceSnap = balanceRef ? await tx.get(balanceRef) : null;

      const offerData = offerSnap && offerSnap.exists ? offerSnap.data() : null;
      const redeemNow = !!(offerData && !offerData.redeemedAtMs);
      const txRecord = {
        ...record,
        discountCode: redeemNow ? offerData.code || explicitDiscountCode || null : explicitDiscountCode,
        discountPct: redeemNow ? pctNumber(offerData.pct) || null : null,
      };

      tx.create(invoiceRef, txRecord);
      if (redeemNow) tx.update(offerToRedeemRef, { redeemedAtMs: createdAtMs });
      if (balanceRef) {
        const currentPoints = balanceSnap && balanceSnap.exists ? Number(balanceSnap.data().points) || 0 : 0;
        tx.set(
          balanceRef,
          { avyayaId, merchant: merchantName, points: currentPoints + loyaltyPoints, updatedAtMs: createdAtMs },
          { merge: true }
        );
        tx.set(entryRef, { points: loyaltyPoints, invoiceId: invoiceRef.id, invoiceNo, createdAtMs });
      }

      // Reset on every attempt — a transaction callback can be retried.
      discountCodeApplied = redeemNow;
      appliedDiscountCode = txRecord.discountCode;
    });
    return res
      .status(201)
      .json({ success: true, invoiceId: invoiceRef.id, invoiceNo, total, discountCodeApplied, discountCode: appliedDiscountCode });
  } catch (e) {
    // ALREADY_EXISTS (gRPC code 6) is exactly the case this whole scheme is
    // for — a redelivered event for a sale already recorded. Anything else
    // is a real write failure and still surfaces as one.
    if (e && e.code === 6) {
      const existing = await invoiceRef.get();
      return res.status(200).json({
        success: true,
        invoiceId: invoiceRef.id,
        invoiceNo,
        total: existing.exists ? existing.data().total : total,
        duplicate: true,
      });
    }
    console.error("invoice write failed", e);
    return badRequest(res, 500, "Could not save the invoice — try again.");
  }
});

// =============================================================================
// GET/POST /lookupLoyalty — "what's this customer's points balance here"
// =============================================================================
exports.lookupLoyalty = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") {
    return badRequest(res, 405, "Only GET or POST is supported.");
  }

  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return; // response already sent

  const raw = req.method === "GET" ? req.query.avyayaId : req.body && req.body.avyayaId;
  const scannedId = normalizeAvyayaId(raw);
  if (!scannedId) {
    return badRequest(res, 422, "avyayaId is required and must look like AVY-XXXX-XXXX.");
  }
  // Read-only: a dynamic QR's alias is resolved but NOT spent here — only
  // receiveInvoice consumes it, so looking up offers never burns the code.
  const avyayaId = (await resolveAlias(scannedId)).avyayaId;

  try {
    const merchant = merchantDoc.businessName || "";
    const balanceSnap = await db.collection("loyaltyPoints").doc(loyaltyDocId(avyayaId, merchant)).get();
    const points = balanceSnap.exists ? Number(balanceSnap.data().points) || 0 : 0;
    return res.status(200).json({ success: true, avyayaId, points });
  } catch (e) {
    console.error("loyalty lookup failed", e);
    return badRequest(res, 500, "Could not look up loyalty points.");
  }
});

// =============================================================================
// Clover POS integration — OAuth connect + webhook-to-receiveInvoice bridge.
//
// How a merchant connects: send them an authorize link you build as
//   https://apisandbox.dev.clover.com/oauth/v2/authorize?client_id=CLOVER_APP_ID&redirect_uri=<this function's URL>&state=<their Avyaya apiKey>
// (sandbox host shown — swap to https://www.clover.com for production).
// Clover redirects back here with ?code=...&merchant_id=...&state=..., which
// cloverOAuthCallback exchanges for a merchant-scoped access token.
//
// ---- exports.cloverOAuthCallback ----
// One-time per merchant connection. Confirms `state` is a real Avyaya apiKey
// (never trusts it blindly), exchanges `code` for an access token, pulls the
// Clover merchant's address, and stores all of it in
// cloverConnections/{cloverMerchantId} — the record cloverWebhook looks up
// on every subsequent order.
//
// ---- exports.cloverWebhook ----
// Clover posts two very different payload shapes to this one URL:
//  (a) one-time setup handshake: { verificationCode } — sent when you click
//      "Send Verification Code" in the dashboard. Logged so you can copy it
//      back into the dashboard's Verification Code field; no further action.
//  (b) ongoing events: { merchants: { <cloverMerchantId>: [{ objectId, type,
//      ts }, ...] } } — for every CREATE on an Order ("O:<orderId>"), fetches
//      the full order from Clover's REST API and looks for an Avyaya ID
//      (AVY-XXXX-XXXX / SNB-XXXX-XXXX, same format normalizeAvyayaId()
//      already validates) inside the order's free-text note. Found: forwards
//      it to this same project's own exports.receiveInvoice over HTTP using
//      the connected merchant's stored apiKey, so every existing validation,
//      total-computation, and offer-auto-redemption rule in receiveInvoice
//      runs completely unchanged — this function only translates a Clover
//      order into the same body receiveInvoice already accepts from any
//      other POS. Not found: logged and skipped. There is currently no way
//      for a Clover order to carry an avyayaId other than a staff member
//      typing it into the order note at checkout (mirrors today's
//      show-the-QR-and-type-it-in step, just moved into Clover's own ticket
//      note) — closing that gap with a real on-register scan is a separate,
//      later build (Clover's Register API), not something this webhook
//      solves on its own.
//
// Known rough edge, flagged rather than guessed at: discount/tax extraction
// below is a best-effort first pass against Clover's documented Order shape.
// Clover's exact discount/tax field semantics can vary by region and order
// type — verify both against a real order payload logged from your own
// sandbox before trusting the numbers on a live invoice.
// =============================================================================
const CLOVER_APP_SECRET = defineSecret("CLOVER_APP_SECRET");

// Not a secret — the same value shown on this app's Settings page in the
// Clover developer dashboard.
// Replaced 2026-10-25: the original app (OZ5OMBKN75EPM) was built against the
// legacy Developer Dashboard; this one was created fresh on the Global
// Developer Platform (GDP) after we traced the unresolved blank "App Market"
// page to a likely legacy/GDP account mismatch. CLOVER_API_BASE below is
// UNVERIFIED for this GDP app — confirm the real sandbox host shown on this
// app's own Settings page before trusting it; do not assume it matches the
// legacy host used previously.
const CLOVER_APP_ID = "5MGWDSQC5WM9P";

const CLOVER_API_BASE = "https://apisandbox.dev.clover.com"; // token/REST host — swap to https://api.clover.com for production
const CLOVER_AUTHORIZE_BASE = "https://sandbox.dev.clover.com"; // human-facing /oauth/v2/authorize host — different from CLOVER_API_BASE; swap to the production authorize host alongside it

// Our own OAuth callback's real, stable URL — needed below because a GDP web
// app's "Alternate Launch Path" ping (merchant_id + client_id, no code) means
// WE must initiate /v2/authorize ourselves, redirect_uri included, rather
// than Clover ever sending us a code directly on that first hit. Confirmed
// against Clover's own docs: "When Clover redirects merchants to the
// Alternate Launch Path, your app must initiate the OAuth flow by calling
// the /v2/authorize endpoint to ensure a seamless launch experience."
const CLOVER_OAUTH_CALLBACK_URL = "https://us-central1-letsgetdirty.cloudfunctions.net/cloverOAuthCallback";

// The Alternate Launch Path (App Market click) carries only merchant_id +
// client_id — which Avyaya account that maps to is looked up from
// cloverConnections at request time (see cloverOAuthCallback). No merchant
// credential lives in this file.
const AVYAYA_ID_EXTRACT_RE = /(AVY|SNB)-[A-Z0-9]{4}-[A-Z0-9]{4}/i; // searches WITHIN free text, unlike the anchored AVYAYA_ID_RE above

function formatCloverAddress(merchant) {
  const a = (merchant && merchant.address) || {};
  return [a.address1, a.address2, a.city, a.state, a.zip].filter(Boolean).join(", ");
}

// Same address formatCloverAddress() builds, plus the merchant's phone
// number appended — matches how Clover's own hosted receipt composes its
// header line (confirmed against a real receipt: "<address>, <phone>. HST #
// ...").
function buildLiveMerchantAddress(merchant) {
  const base = formatCloverAddress(merchant);
  const phone = merchant && merchant.phoneNumber;
  return [base, phone].filter(Boolean).join(", ") || null;
}

// Clover's REST API has no single documented field for a merchant's GST/
// HST/VAT business number — it's configured as free-text in the dashboard's
// Setup > Receipts page. Confirmed from real logs (2026-11-05): that same
// free-text field bundles the ADDRESS and the tax number into ONE string —
// e.g. "Foothill BLVD, Sunnyvale, CA, 95014, 0123456789. HST # 123456782
// RT0001 (TEST)" — which is why merchant.address (a separate, still-blank
// structured field on this test merchant) never had anything to show. This
// pulls out that whole quoted JSON string value (wherever it lives —
// properties.receiptProperties looked the likeliest candidate, but this
// doesn't hardcode that field name in case it's wrong) and splits it into an
// address half and a tax-id half. Best-effort/non-fatal: every caller falls
// back to merchant.address / the merchant doc's manual gstin when this finds
// nothing.
const TAX_WORD_RE = /\b(?:GST|HST|VAT|PST|QST)\b/i;

// How long a merchant's fetched receipt-header (address + tax id) is trusted
// before re-asking Clover. See the throttle note in cloverWebhook.
const MERCHANT_HEADER_TTL_MS = 60 * 60 * 1000;

/** Control-flow marker: the cached merchant header is still fresh, skip the refetch. */
class SkipMerchantRefresh extends Error {}

// Walks any Clover payload and collects its STRING leaves.
//
// Why a walk rather than a regex over JSON.stringify(): Clover stores some
// settings DOUBLE-ENCODED — a JSON object serialised into a string value, e.g.
// receiptProperties: "{\"storeHeadline\":\"Foothill BLVD, … taxId:HST # …\"}".
// Matching quoted runs in the stringified payload therefore returned the
// escaped object literal, and unescaping it produced the literal text
// '{"storeHeadline":"…"}' — which is exactly what got saved as the merchant's
// address on real invoices (confirmed in the 2026-11-12 logs). Parsing those
// nested strings instead reaches the real leaf.
function collectStringLeaves(value, out = [], depth = 0) {
  if (depth > 6 || out.length > 400) return out;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^[[{]/.test(trimmed)) {
      try {
        collectStringLeaves(JSON.parse(trimmed), out, depth + 1);
        return out;
      } catch (_) {
        // Not actually JSON — keep it as the plain string it is.
      }
    }
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectStringLeaves(v, out, depth + 1);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectStringLeaves(v, out, depth + 1);
  }
  return out;
}

function extractCloverReceiptHeaderBlob(merchant, properties) {
  const leaves = collectStringLeaves(properties, collectStringLeaves(merchant));
  const hit = leaves.find((s) => TAX_WORD_RE.test(s));
  return hit ? hit.replace(/\s+/g, " ").trim() : null;
}

function splitCloverReceiptHeaderBlob(blob) {
  if (!blob) return { address: null, taxId: null };
  const m = blob.match(TAX_WORD_RE);
  if (!m) return { address: blob.trim() || null, taxId: null };
  const taxId = blob.slice(m.index).trim();
  // Strip whatever label the merchant typed ahead of the number ("taxId:",
  // "Business No -", …) plus trailing punctuation, so the address half ends at
  // the real last address token (the phone number) and not mid-label.
  const address = blob
    .slice(0, m.index)
    .replace(/[\s.,;|-]*(?:tax\s*id|taxid|business\s*(?:no|number)|reg(?:istration)?\s*(?:no|number)?)\s*[:#-]*\s*$/i, "")
    .replace(/[\s.,;|-]+$/, "")
    .trim();
  return { address: address || null, taxId };
}

// Clover's refresh tokens are single-use — confirmed from their own docs,
// not guessed: each refresh call invalidates the old refresh_token and
// returns a new one, which must be saved or the next refresh fails.
//
// Confirmed root cause of two real outages (2026-10-31): cloverWebhook can
// receive multiple near-simultaneous HTTP calls for one real transaction
// (see the ACTION_MODIFY_ORDER/webhook comment below — "the same order can
// fire multiple UPDATE events, seen twice for one real sale"). Each call
// independently reads cloverConnections, and if both see the same
// not-yet-expired-looking token and both call this function around the same
// moment, the second one is refreshing with a refresh_token the first call
// already consumed — which Clover rejects outright ("Invalid refresh
// token"), permanently breaking the connection until a manual reconnect.
// The re-read immediately below closes most of that window: by the time
// this specific function actually runs (after getFreshCloverConnection's
// own check, plus whatever the caller already did), a concurrent winner has
// usually already written its update, so re-checking against a FRESH read
// catches that and reuses it instead of racing a doomed second refresh call.
// Not a perfect lock — a true fix would need a transaction or claim/lease
// pattern — but it directly targets the actual race that broke this twice.
async function refreshCloverAccessToken(cloverMerchantId, conn) {
  const freshSnap = await db.collection("cloverConnections").doc(cloverMerchantId).get();
  const freshConn = freshSnap.exists ? freshSnap.data() : conn;
  const EXPIRY_BUFFER_MS = 60 * 1000;
  if (freshConn.accessTokenExpiresAtMs && freshConn.accessTokenExpiresAtMs - EXPIRY_BUFFER_MS > Date.now()) {
    // A concurrent call already refreshed it since we last read this connection — use that
    // result instead of attempting a second refresh with a refresh_token that's now stale.
    return freshConn;
  }

  const refreshRes = await fetch(`${CLOVER_API_BASE}/oauth/v2/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: CLOVER_APP_ID, refresh_token: freshConn.refreshToken }),
  });
  const refreshJson = await refreshRes.json();
  if (!refreshRes.ok || !refreshJson.access_token) {
    throw new Error("Clover token refresh failed: " + JSON.stringify(refreshJson));
  }
  const updated = {
    accessToken: refreshJson.access_token,
    refreshToken: refreshJson.refresh_token || freshConn.refreshToken,
    accessTokenExpiresAtMs: refreshJson.access_token_expiration ? refreshJson.access_token_expiration * 1000 : null,
    refreshTokenExpiresAtMs: refreshJson.refresh_token_expiration ? refreshJson.refresh_token_expiration * 1000 : null,
  };
  await db.collection("cloverConnections").doc(cloverMerchantId).update(updated);
  return { ...freshConn, ...updated };
}

// Returns a connection object guaranteed to carry a currently-valid
// accessToken, refreshing first if it's expired (or missing an expiry
// altogether — covers connections made before refresh support existed,
// which have no refreshToken stored and so can't be refreshed at all; those
// will simply keep failing with 401 until the merchant reconnects).
async function getFreshCloverConnection(cloverMerchantId, conn) {
  const EXPIRY_BUFFER_MS = 60 * 1000;
  const isExpiredOrUnknown = !conn.accessTokenExpiresAtMs || conn.accessTokenExpiresAtMs - EXPIRY_BUFFER_MS < Date.now();
  if (conn.refreshToken && isExpiredOrUnknown) {
    return refreshCloverAccessToken(cloverMerchantId, conn);
  }
  return conn;
}

// Best-effort discount total, in cents, from a fetched Clover order.
// Clover's Discount object (confirmed from their REST reference) carries
// either `amount` (cents, signed negative) or `percentage` (a positive
// integer) with a `name` — never both. The nested list shape under
// order.discounts / lineItem.discounts isn't independently confirmed here
// (Clover's own API reference page didn't render the exact JSON through
// normal fetching), only inferred from the same `{ elements: [...] }`
// wrapper this file already relies on for order.lineItems and
// order.payments. Treat this as the same kind of first pass already
// flagged above for tax — verify against a real order carrying a real
// discount (once the on-device discount-application flow exists) before
// fully trusting the number on a live invoice.
function cloverDiscountAmountCents(discount, baseAmountCents) {
  if (!discount) return 0;
  if (typeof discount.amount === "number") return Math.abs(discount.amount);
  if (typeof discount.percentage === "number") return Math.round((discount.percentage / 100) * baseAmountCents);
  return 0;
}

function cloverOrderDiscountCents(order, lineItems) {
  let totalCents = 0;
  const orderSubtotalCents = lineItems.reduce((s, li) => s + (li.price || 0), 0);
  const orderDiscounts = (order.discounts && order.discounts.elements) || [];
  for (const d of orderDiscounts) totalCents += cloverDiscountAmountCents(d, orderSubtotalCents);
  for (const li of lineItems) {
    const liDiscounts = (li.discounts && li.discounts.elements) || [];
    for (const d of liDiscounts) totalCents += cloverDiscountAmountCents(d, li.price || 0);
  }
  return totalCents;
}

// avyaya-flex-scan bakes the redeemed offer's own code into the Clover
// discount's name as a trailing "[CODE]" (MainActivity.applyBestDiscountIfAny
// — same bracket convention its on-screen offer list already uses), so the
// exact offer redeemed is recoverable here instead of guessed. Without this,
// receiveInvoice falls back to auto-detecting the customer's best active
// offer, which can mark the wrong one redeemed when more than one is active.
function extractAppliedOfferCode(order, lineItems) {
  const orderDiscounts = (order.discounts && order.discounts.elements) || [];
  const lineItemDiscounts = lineItems.flatMap((li) => (li.discounts && li.discounts.elements) || []);
  for (const d of [...orderDiscounts, ...lineItemDiscounts]) {
    const m = String((d && d.name) || "").match(/\[([^\]]+)\]\s*$/);
    if (m) return m[1].trim();
  }
  return null;
}

exports.cloverOAuthCallback = onRequest({ cors: true, secrets: [CLOVER_APP_SECRET] }, async (req, res) => {
  const { code, merchant_id: cloverMerchantId, state: avyayaApiKey, client_id: cloverClientId } = req.query;

  // A GDP web app clicked from the App Market hits this same URL (its
  // "Alternate Launch Path") TWICE — confirmed against Clover's own docs,
  // not guessed: the first hit carries only merchant_id + client_id (no code
  // at all), and "your app must initiate the OAuth flow by calling the
  // /v2/authorize endpoint" itself in response — Clover does not push a code
  // to a web app's launch path unprompted. Only the SECOND hit (Clover
  // redirecting back after that authorize call) carries a real code + state.
  if (!code && cloverMerchantId && cloverClientId) {
    // Which Avyaya account this Clover merchant belongs to comes from the
    // connection record a previous OAuth completion stored — never a key
    // baked into source (this repo is public). A merchant that has never
    // connected has no record yet and is told so, rather than being
    // silently attached to somebody else's account.
    const connSnap = await db.collection("cloverConnections").doc(String(cloverMerchantId)).get();
    const linkedApiKey = connSnap.exists ? connSnap.data().avyayaApiKey : null;
    if (!linkedApiKey) {
      return res
        .status(404)
        .send("This Clover merchant isn't linked to an Avyaya account yet. Connect it from the Avyaya merchant portal first, then retry from the Clover App Market.");
    }
    const authorizeUrl =
      `${CLOVER_AUTHORIZE_BASE}/oauth/v2/authorize?client_id=${encodeURIComponent(cloverClientId)}` +
      `&merchant_id=${encodeURIComponent(cloverMerchantId)}` +
      `&redirect_uri=${encodeURIComponent(CLOVER_OAUTH_CALLBACK_URL)}` +
      `&state=${encodeURIComponent(linkedApiKey)}`;
    return res.redirect(authorizeUrl);
  }

  if (!code || !cloverMerchantId || !avyayaApiKey) {
    return badRequest(res, 422, "Missing code, merchant_id, or state on Clover's redirect.");
  }

  try {
    const tokenRes = await fetch(`${CLOVER_API_BASE}/oauth/v2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: CLOVER_APP_ID, client_secret: CLOVER_APP_SECRET.value(), code }),
    });
    const tokenJson = await tokenRes.json();
    if (!tokenRes.ok || !tokenJson.access_token) {
      console.error("Clover token exchange failed", tokenJson);
      return badRequest(res, 502, "Clover did not return an access token.");
    }

    // Confirm the apiKey passed through `state` is a real Avyaya merchant before trusting it.
    const merchantSnap = await db.collection("merchants").where("apiKey", "==", avyayaApiKey).limit(1).get();
    if (merchantSnap.empty) {
      return badRequest(res, 401, "The state parameter doesn't match a known Avyaya merchant apiKey.");
    }
    const avyayaMerchant = merchantSnap.docs[0].data();

    let merchantAddress = "";
    try {
      const merchantInfoRes = await fetch(`${CLOVER_API_BASE}/v3/merchants/${cloverMerchantId}`, {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (merchantInfoRes.ok) merchantAddress = formatCloverAddress(await merchantInfoRes.json());
    } catch (e) {
      console.error("Could not fetch Clover merchant address (non-fatal)", e);
    }

    await db.collection("cloverConnections").doc(String(cloverMerchantId)).set({
      avyayaApiKey,
      avyayaBusinessName: avyayaMerchant.businessName || null,
      merchantAddress,
      accessToken: tokenJson.access_token,
      // GDP's v2/OAuth flow issues EXPIRING tokens (confirmed by a real 401
      // roughly an hour after connecting, during this session) — the legacy
      // app's tokens never needed this. Both expirations come back as Unix
      // seconds; stored as ms to match Date.now() elsewhere in this file.
      refreshToken: tokenJson.refresh_token || null,
      accessTokenExpiresAtMs: tokenJson.access_token_expiration ? tokenJson.access_token_expiration * 1000 : null,
      refreshTokenExpiresAtMs: tokenJson.refresh_token_expiration ? tokenJson.refresh_token_expiration * 1000 : null,
      connectedAtMs: Date.now(),
    });

    return res.status(200).send("Clover connected to Avyaya — you can close this tab.");
  } catch (e) {
    console.error("cloverOAuthCallback failed", e);
    return badRequest(res, 500, "Could not complete the Clover connection.");
  }
});

exports.cloverWebhook = onRequest({ cors: true }, async (req, res) => {
  const body = req.body || {};

  // (a) one-time verification handshake — copy this value into the dashboard's Verification Code field.
  if (body.verificationCode) {
    console.error("Clover webhook verificationCode:", body.verificationCode);
    return res.status(200).json({ received: true });
  }

  // (b) ongoing order events — processed fully before responding, since Cloud
  // Functions v2 may freeze background work that continues after a response
  // is sent. Fine at low volume; move to a Cloud Tasks queue if that changes.
  const merchants = body.merchants || {};
  for (const cloverMerchantId of Object.keys(merchants)) {
    const connSnap = await db.collection("cloverConnections").doc(cloverMerchantId).get();
    if (!connSnap.exists) {
      console.error("No Clover connection on file for merchant", cloverMerchantId);
      continue;
    }
    let conn = connSnap.data();
    try {
      conn = await getFreshCloverConnection(cloverMerchantId, conn);
    } catch (e) {
      console.error("Could not refresh Clover access token for merchant", cloverMerchantId, e);
      continue;
    }

    // Live-refetch the merchant's address/phone/tax-id on every webhook call
    // instead of only trusting the one-time snapshot cloverOAuthCallback took
    // at connect time — a merchant editing their receipt header afterward
    // (as Setup > Receipts) was going stale on every invoice until this ran.
    // Fully non-fatal: falls back to the cached conn.merchantAddress (or the
    // generic placeholder further below) on any failure.
    //
    // THROTTLED to once an hour per merchant, because "every webhook call" was
    // far more calls than it sounds: one real sale fires 3-4 duplicate webhook
    // events (see the ACTION_MODIFY_ORDER note below), each doing 2 merchant
    // API calls — and Clover answered with 429 Too Many Requests on the
    // majority of them (confirmed in the 2026-11-11/12 logs:
    // "merchantInfoRes:429"), which is what left structuredAddress null. A
    // merchant's receipt header changes a few times a year at most, so an hour
    // of staleness costs nothing and this stays correct while cutting the API
    // load by ~100x at scale. The cached value is used verbatim in between.
    let liveMerchantAddress = conn.merchantAddress || null;
    let liveTaxId = conn.merchantTaxId || null;
    const headerCheckedAtMs = conn.merchantHeaderCheckedAt?.toMillis?.() ?? 0;
    const headerIsFresh = Date.now() - headerCheckedAtMs < MERCHANT_HEADER_TTL_MS;
    try {
      if (headerIsFresh) {
        throw new SkipMerchantRefresh();
      }
      const headers = { Authorization: `Bearer ${conn.accessToken}` };
      const [merchantInfoRes, propsRes] = await Promise.all([
        fetch(`${CLOVER_API_BASE}/v3/merchants/${cloverMerchantId}`, { headers }),
        fetch(`${CLOVER_API_BASE}/v3/merchants/${cloverMerchantId}/properties`, { headers }),
      ]);
      const merchantInfo = merchantInfoRes.ok ? await merchantInfoRes.json() : null;
      const properties = propsRes.ok ? await propsRes.json() : null;

      // The structured merchant.address object (Setup > Business
      // Information) — usually blank on this test merchant; see below for
      // the actual source of the address text that shows up on receipts.
      const structuredAddress = merchantInfo && buildLiveMerchantAddress(merchantInfo);

      // The real source, confirmed from logs: Clover's one free-text
      // receipt-header field bundles address + phone + tax id into a single
      // string. Prefer whatever it contains over the (usually blank)
      // structured fields above.
      const headerBlob = extractCloverReceiptHeaderBlob(merchantInfo, properties);
      const { address: blobAddress, taxId: blobTaxId } = splitCloverReceiptHeaderBlob(headerBlob);

      const freshAddress = blobAddress || structuredAddress;

      // The receipt-header blob is the only source Clover exposes for this —
      // its REST API has no structured GST/HST field (see the note on
      // extractCloverReceiptHeaderBlob). This used to call a since-renamed
      // extractCloverTaxId(), i.e. a ReferenceError that threw every single
      // webhook right here — after the address write below but before
      // liveTaxId was ever set, so invoices silently lost the tax number.
      if (freshAddress) liveMerchantAddress = freshAddress;
      if (blobTaxId) liveTaxId = blobTaxId;

      // One write carrying both values plus the checked-at stamp the throttle
      // reads. Only when something actually changed, so a merchant who never
      // edits their header costs one write an hour, not one per sale. The
      // stamp is written even when nothing changed, otherwise the throttle
      // would never engage.
      const patch = { merchantHeaderCheckedAt: admin.firestore.FieldValue.serverTimestamp() };
      if (freshAddress && freshAddress !== conn.merchantAddress) patch.merchantAddress = freshAddress;
      if (blobTaxId && blobTaxId !== conn.merchantTaxId) patch.merchantTaxId = blobTaxId;
      await db.collection("cloverConnections").doc(cloverMerchantId).update(patch);

      console.error(
        `Clover merchant/properties for ${cloverMerchantId} — merchantInfoRes:${merchantInfoRes.status} propsRes:${propsRes.status} ` +
          `structuredAddress:${structuredAddress} headerBlob:${headerBlob} -> address:${liveMerchantAddress} taxId:${liveTaxId}`
      );
    } catch (e) {
      if (e instanceof SkipMerchantRefresh) {
        // Normal, expected path for all but the first webhook each hour.
        console.log(
          `Clover merchant header for ${cloverMerchantId} is cached (checked ${Math.round((Date.now() - headerCheckedAtMs) / 60000)}m ago) — ` +
            `address:${liveMerchantAddress} taxId:${liveTaxId}`
        );
      } else {
        console.error(`Could not live-refresh Clover merchant address/tax id for ${cloverMerchantId} (non-fatal):`, e);
      }
    }

    for (const event of merchants[cloverMerchantId]) {
      // Confirmed against a real GDP sandbox order: a sale rung up through
      // "New sale" surfaces as type "UPDATE", not "CREATE" — the order is
      // evidently created first and only the subsequent update (items/
      // payment attached) reaches this webhook. Accepting both is safe: the
      // same order can fire multiple UPDATE events (seen twice for one real
      // sale), and receiveInvoice's own (merchant, invoiceNo) duplicate check
      // already protects against writing the same invoice more than once.
      if (!["CREATE", "UPDATE"].includes(event.type) || !String(event.objectId || "").startsWith("O:")) continue;
      const orderId = event.objectId.slice(2);

      try {
        // Try WITH lineItems.item expanded first (needed for SKU — see the
        // items.map below). This previously lived as the ONLY fetch and took
        // down EVERY invoice the moment the app's OAuth grant didn't cover
        // the Inventory scope that expansion needs — "Invalid permissions
        // for expandable fields" rejects the WHOLE request, not just that
        // field. Never doing that again: if this fetch fails for ANY reason
        // (permissions still not right, a bad reconnect, anything), it falls
        // straight back to the exact same safe, non-expanded fetch that's
        // been running this whole time. SKU is a bonus when it works: it
        // must never be a liability when it doesn't.
        const baseExpand = "lineItems,payments,discounts,lineItems.discounts";
        let orderRes = await fetch(
          `${CLOVER_API_BASE}/v3/merchants/${cloverMerchantId}/orders/${orderId}?expand=${baseExpand},lineItems.item`,
          { headers: { Authorization: `Bearer ${conn.accessToken}` } }
        );
        if (!orderRes.ok) {
          console.error(`SKU-expanded order fetch failed for ${orderId}, falling back to the safe fetch (non-fatal):`, await orderRes.text());
          orderRes = await fetch(
            `${CLOVER_API_BASE}/v3/merchants/${cloverMerchantId}/orders/${orderId}?expand=${baseExpand}`,
            { headers: { Authorization: `Bearer ${conn.accessToken}` } }
          );
        }
        const order = await orderRes.json();
        if (!orderRes.ok) {
          console.error("Could not fetch Clover order", orderId, order);
          continue;
        }

        // The merchant-facing "Note for item or service" field (Virtual
        // Terminal) is NOT stored on the order itself — confirmed against a
        // real sandbox order — it lands on the PAYMENT object instead.
        // Checking order.note too, in case a different checkout flow (a
        // physical register ticket note) does attach it there.
        const payments = (order.payments && order.payments.elements) || [];
        const noteText = payments.map((p) => p.note || "").join(" ") + " " + String(order.note || "");
        const extractMatch = noteText.match(AVYAYA_ID_EXTRACT_RE);
        const avyayaId = extractMatch ? normalizeAvyayaId(extractMatch[0]) : null;
        if (!avyayaId) {
          console.error(`Order ${orderId} has no Avyaya ID in its order/payment notes — skipped.`);
          continue;
        }
        // null with today's Flex build, which forwards only the bare ID — see transactionQr.js
        const qrToken = findTransactionToken(noteText);

        const lineItems = (order.lineItems && order.lineItems.elements) || [];
        const items = lineItems.map((li) => ({
          name: li.name || "Item",
          qty: 1, // Clover bills each unit as its own lineItem rather than carrying a qty field
          unit: (li.price || 0) / 100, // Clover amounts are in cents
          // Full SKU lives on the linked Inventory Item (li.item.sku/.code) —
          // present when the SKU-expanded fetch above succeeded. Falls back
          // to li.code (a product code Clover puts directly on the line
          // item, no Inventory permission needed) when it didn't — either
          // because the fallback fetch ran, or because this particular line
          // item was never linked to an Inventory item to begin with.
          sku: (li.item && (li.item.sku || li.item.code)) || li.code || null,
        }));
        if (!items.length) {
          console.error(`Order ${orderId} has no line items — skipped.`);
          continue;
        }

        const appliedOfferCode = extractAppliedOfferCode(order, lineItems);

        // Cashier name — Clover's own hosted receipt for this exact order
        // shows "Order Employee" / "Cashier", confirming the data exists,
        // but order.employee on the base order object (no expand needed —
        // confirmed via Clover's own docs) is only an id reference; the name
        // needs a SEPARATE call to the dedicated employee endpoint. Kept
        // fully isolated from the main flow on purpose: expanding
        // lineItems.item directly on the order fetch (for SKU, above) took
        // down EVERY invoice when the app's OAuth grant didn't cover that
        // scope — this call can fail (permissions, 404, anything) and the
        // invoice still gets created with cashier simply left null.
        let cashierName = null;
        if (order.employee && order.employee.id) {
          try {
            const empRes = await fetch(
              `${CLOVER_API_BASE}/v3/merchants/${cloverMerchantId}/employees/${order.employee.id}`,
              { headers: { Authorization: `Bearer ${conn.accessToken}` } }
            );
            if (empRes.ok) {
              const emp = await empRes.json();
              cashierName = emp.name || null;
            } else {
              console.error(`Could not fetch Clover employee ${order.employee.id} for order ${orderId} (non-fatal):`, await empRes.text());
            }
          } catch (e) {
            console.error(`Error fetching Clover employee for order ${orderId} (non-fatal):`, e);
          }
        }

        const receiveRes = await fetch(`${req.protocol}://${req.get("host")}/receiveInvoice`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${conn.avyayaApiKey}` },
          body: JSON.stringify({
            avyayaId,
            items,
            discount: cloverOrderDiscountCents(order, lineItems) / 100,
            discountCode: appliedOfferCode || undefined, // omitted (not null) so JSON.stringify drops it and receiveInvoice falls back to auto-detect, same as before this existed
            tax: (order.taxAmount || 0) / 100,
            orderType: "Walk-in",
            invoiceNo: String(orderId),
            merchantName: conn.avyayaBusinessName,
            merchantAddress: liveMerchantAddress || "Address on file with Clover",
            merchantTaxId: liveTaxId || undefined,
            transactionTime: new Date(order.createdTime || Date.now()).toISOString(),
            cashier: cashierName || undefined,
            cloverMerchantId: cloverMerchantId || undefined,
            qrToken: qrToken || undefined,
          }),
        });
        if (!receiveRes.ok) {
          console.error("receiveInvoice rejected Clover order", orderId, await receiveRes.text());
        } else {
          console.error(`Order ${orderId} -> Avyaya invoice for ${avyayaId}`);
        }
      } catch (e) {
        console.error("Error processing Clover order", orderId, e);
      }
    }
  }

  return res.status(200).json({ received: true });
});

// =============================================================================
// Square POS integration — webhook-to-receiveInvoice bridge. Unlike Clover,
// Square documents an explicit field built for exactly this purpose:
// Order.reference_id ("a client-specified ID to associate an entity in
// another system with this order") — confirmed against a real sandbox order
// before relying on it, same discipline as everything else in this file.
//
// Auth model: Square webhook requests are verified per-request via an
// HMAC-SHA256 signature (x-square-hmacsha256-signature header), computed as
// HMAC(notificationUrl + rawRequestBody, signatureKey) — exact algorithm
// taken from Square's own square-nodejs-sdk source (WebhooksHelper), not
// guessed. notificationUrl must match this function's deployed URL byte-for-
// byte with whatever is configured in the Square Developer Dashboard's
// webhook subscription.
//
// Event payloads are lightweight (merchant_id, type, data.id) — the full
// order, including reference_id and line items, requires a follow-up GET,
// same "notification is thin, fetch the real object" pattern as Clover.
// =============================================================================
const SQUARE_SIGNATURE_KEY = defineSecret("SQUARE_SIGNATURE_KEY");
const SQUARE_NOTIFICATION_URL = "https://us-central1-letsgetdirty.cloudfunctions.net/squareWebhook";
const SQUARE_API_BASE = "https://connect.squareupsandbox.com"; // swap to https://connect.squareup.com for production
const SQUARE_API_VERSION = "2026-10-16";

function verifySquareSignature(rawBody, signatureHeader, signatureKey) {
  if (!signatureHeader || !signatureKey) return false;
  const hmac = crypto.createHmac("sha256", signatureKey);
  hmac.update(SQUARE_NOTIFICATION_URL + rawBody);
  const expected = hmac.digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

exports.squareWebhook = onRequest({ cors: true, secrets: [SQUARE_SIGNATURE_KEY] }, async (req, res) => {
  const signatureHeader = req.get("x-square-hmacsha256-signature");
  const rawBody = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body || {});
  if (!verifySquareSignature(rawBody, signatureHeader, SQUARE_SIGNATURE_KEY.value())) {
    console.error("Square webhook signature verification failed");
    return res.status(401).json({ received: false });
  }

  const event = req.body || {};
  const merchantId = event.merchant_id;
  const eventType = event.type || "";

  // Only order.* events carry a reference_id we can act on; ignore the rest
  // (payment.*, customer.*, etc.) rather than silently mis-handling them.
  if (!eventType.startsWith("order.") || !merchantId) {
    return res.status(200).json({ received: true });
  }

  try {
    const connSnap = await db.collection("squareConnections").doc(merchantId).get();
    if (!connSnap.exists) {
      console.error("No Square connection on file for merchant", merchantId);
      return res.status(200).json({ received: true });
    }
    const conn = connSnap.data();
    const orderId = event.data && event.data.id;
    if (!orderId) return res.status(200).json({ received: true });

    const orderRes = await fetch(`${SQUARE_API_BASE}/v2/orders/${orderId}`, {
      headers: { Authorization: `Bearer ${conn.accessToken}`, "Square-Version": SQUARE_API_VERSION },
    });
    const orderJson = await orderRes.json();
    if (!orderRes.ok) {
      console.error("Could not fetch Square order", orderId, orderJson);
      return res.status(200).json({ received: true });
    }
    const order = orderJson.order;

    // Primary path: order.reference_id, set directly by whoever created the
    // order via API (e.g. Avyaya's own POS bridge).
    //
    // Fallback: a cashier using Square's own POS app (Square for
    // Restaurants' "scan customer QR at checkout" feature) never touches
    // order.reference_id at all — it only attaches order.customer_id to a
    // Customer Directory record. So when reference_id is absent, resolve
    // customer_id -> GET /v2/customers/{id} -> that customer's own
    // reference_id, which is where the Avyaya ID lives once a customer has
    // been enrolled in the merchant's Square Customer Directory with their
    // Avyaya ID set as reference_id. order.reference_id and
    // order.customer_id are independent fields — Square never copies one
    // into the other.
    let avyayaId = normalizeAvyayaId(order.reference_id);
    if (!avyayaId && order.customer_id) {
      try {
        const custRes = await fetch(`${SQUARE_API_BASE}/v2/customers/${order.customer_id}`, {
          headers: { Authorization: `Bearer ${conn.accessToken}`, "Square-Version": SQUARE_API_VERSION },
        });
        const custJson = await custRes.json();
        if (custRes.ok && custJson.customer) {
          avyayaId = normalizeAvyayaId(custJson.customer.reference_id);
        } else {
          console.error("Could not fetch Square customer", order.customer_id, custJson);
        }
      } catch (e) {
        console.error("Error resolving Square customer_id -> reference_id", e);
      }
    }
    if (!avyayaId) {
      console.log(`Square order ${orderId} has no Avyaya ID in reference_id or via customer_id — skipped.`);
      return res.status(200).json({ received: true });
    }

    const items = (order.line_items || []).map((li) => ({
      name: li.name || "Item",
      qty: parseFloat(li.quantity) || 1,
      unit: ((li.base_price_money && li.base_price_money.amount) || 0) / 100,
      // Square's OrderLineItem never carries a SKU directly (confirmed
      // against Square's own API reference) — only catalog_object_id, which
      // points at a CatalogItemVariation in the separate Catalog API. Real
      // SKU capture here needs a dedicated Catalog lookup (batch-retrievable
      // by catalog_object_id, ideally cached — a per-order N+1 call
      // otherwise), which is a real integration, not a one-line add. Left
      // null rather than guessed or silently omitted.
      sku: null,
    }));
    if (!items.length) {
      console.log(`Square order ${orderId} has no line items — skipped.`);
      return res.status(200).json({ received: true });
    }

    const receiveRes = await fetch(`${req.protocol}://${req.get("host")}/receiveInvoice`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${conn.avyayaApiKey}` },
      body: JSON.stringify({
        avyayaId,
        items,
        discount: ((order.total_discount_money && order.total_discount_money.amount) || 0) / 100,
        tax: ((order.total_tax_money && order.total_tax_money.amount) || 0) / 100,
        orderType: "Walk-in",
        invoiceNo: String(orderId),
        merchantName: conn.avyayaBusinessName,
        merchantAddress: conn.merchantAddress || "Address on file with Square",
        transactionTime: order.created_at || new Date().toISOString(),
      }),
    });
    if (!receiveRes.ok) {
      console.error("receiveInvoice rejected Square order", orderId, await receiveRes.text());
    } else {
      console.log(`Square order ${orderId} -> Avyaya invoice for ${avyayaId}`);
    }
  } catch (e) {
    console.error("Error processing Square order", e);
  }

  return res.status(200).json({ received: true });
});

// =============================================================================
// Stripe Checkout — merchants pay a fee to launch a campaign from
// campaign-restaurant/campaign-groceries (any future per-vertical campaign
// page should call the same endpoint rather than duplicate this).
//
// Flow: the campaign builder page, instead of writing straight to Firestore
// the way it used to, POSTs its campaign payload to createCampaignCheckout,
// which computes the price and returns a Stripe-hosted Checkout URL to
// redirect to. The actual `campaigns` doc is only written by stripeWebhook,
// after Stripe confirms payment (checkout.session.completed) — never on the
// client's own success-page load, so a merchant can't skip paying by just
// navigating to the success URL. The full campaign payload is stashed in a
// pendingCampaignCheckouts doc (Stripe metadata caps at 500 chars/value,
// too small for merchant-portal's nested criteria/filters/pricing) and
// looked back up by its short doc id, which is what actually rides through
// Checkout Session metadata.
//
// Field choices below (ui_mode, billing_address_collection,
// phone_number_collection, automatic_tax, allow_promotion_codes,
// submit_type, integration_identifier, origin_context) were specified
// exactly as given by the user's Checkout Studio configuration — not
// independently chosen here. integration_identifier/origin_context in
// particular read as mobile-app-flavored for what is actually a web page;
// flagged in the TODO doc rather than silently changed.
// =============================================================================
const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
const STRIPE_WEBHOOK_SECRET = defineSecret("STRIPE_WEBHOOK_SECRET");

// Two separate pricing models exist across the three pages that call this
// endpoint — never trust a client-submitted amount for either, always
// recompute server-side from the campaign's own declared parameters.
//
// Model A — campaign-restaurant / campaign-groceries: flat rate per
// selected criterion. From "Campaign requirements-2.xlsx", Sheet2 ("Pricing
// per parameter"), cross-checked against Sheet1's full Basic/Standard/
// Premium breakdown: all 11 currently-live criteria price identically at
// ₹20 each, regardless of tier. No base fee, no discount-depth component.
const CAMPAIGN_PRICE_PER_CRITERION_PAISE = 2000; // ₹20

// Model B — merchant-portal (the actual production campaign builder, found
// to be a different, more developed page than the two above after the flat
// model shipped). Replicated verbatim from its own tierAmount()/
// CUSTOM_PER_CRITERION_WEEKLY in merchant-portal/index.html — not a
// separate invention; if that client-side rate card ever changes, this must
// change with it.
const MP_TIER_WEEKLY_BASE_INDIA = { basic: 499, standard: 999, premium: 1999 };
const MP_TIER_MONTHLY_BASE_CANADA = { basic: 50, standard: 75, premium: 100 };
const MP_CUSTOM_PER_CRITERION_WEEKLY = { India: 150, Canada: 10 };

function currencyForCountry(country) {
  return country === "Canada" ? "cad" : "inr";
}

/** Returns { amountSmallestUnit, currency } — Stripe's smallest-unit amount (paise/cents), never a float rupee/dollar value. */
function computeCampaignPrice(campaign) {
  const country = campaign.country === "Canada" ? "Canada" : "India";
  const currency = currencyForCountry(country);

  if (campaign.pricingModel === "merchant_portal_tiered") {
    const p = campaign.pricing || {};
    const weeks = Math.max(1, parseInt(p.weeks, 10) || 1);
    if (p.mode === "simple" || p.isPerCriterion) {
      const rate = MP_CUSTOM_PER_CRITERION_WEEKLY[country];
      const count = Math.max(0, parseInt(p.selectedCount, 10) || 0);
      return { amountSmallestUnit: rate * weeks * count * 100, currency };
    }
    const rupeesOrDollars =
      country === "Canada" ? MP_TIER_MONTHLY_BASE_CANADA[p.tierKey] || 0 : (MP_TIER_WEEKLY_BASE_INDIA[p.tierKey] || 0) * weeks;
    return { amountSmallestUnit: rupeesOrDollars * 100, currency };
  }

  // Default: Model A, flat per-criterion (campaign-restaurant/campaign-groceries).
  const criteria = Array.isArray(campaign.criteria) ? campaign.criteria : [];
  return { amountSmallestUnit: criteria.length * CAMPAIGN_PRICE_PER_CRITERION_PAISE, currency };
}

const TERMS_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Checks a campaign sent by a page. Returns { campaign, plan } or { problem }: a sentence for the merchant. */
function prepareCampaign(asked, merchantDoc, options) {
  if (!asked || typeof asked !== "object") return { problem: "campaign is required." };
  // Who is paying comes from their account, never from the page.
  const campaign = { ...asked, merchantEmail: merchantDoc.email, businessName: merchantDoc.businessName };
  for (const k of ["plan", "terms", "termsVersion", "viaSubscription"]) delete campaign[k];
  if (campaign.pricingModel !== "merchant_portal_tiered") return { campaign, plan: null };
  campaign.category = merchantDoc.category;
  campaign.country = merchantDoc.country || "India";
  campaign.city = merchantDoc.city || null;
  campaign.address = merchantDoc.address || null;
  // Everything needed to send the offers is checked and stored now, so the
  // server can send them after payment whether or not the page is still open.
  const { plan, problem } = readPlan(asked.plan, merchantDoc, Date.now(), options);
  if (problem) return { problem };
  const p = campaign.pricing || {};
  campaign.pricing = {
    mode: plan.mode === "simple" ? "simple" : "dense",
    tierKey: plan.tierKey,
    isPerCriterion: plan.tierKey === "custom",
    weeks: plan.mode === "cart" ? 1 : p.weeks,
    selectedCount: pricedCount(plan),
  };
  return { campaign, plan };
}

/** What an offer shows about the merchant, and what matching needs. */
function merchantForOffers(m) {
  return {
    businessName: m.businessName, category: m.category, country: m.country || "India",
    city: m.city || null, province: m.province || null, address: m.address || null,
  };
}

// =============================================================================
// POST /createCampaignCheckout
// =============================================================================
exports.createCampaignCheckout = onRequest({ cors: true, secrets: [STRIPE_SECRET_KEY] }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");

  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return; // response already sent

  const { campaign: asked, returnUrl } = req.body || {};
  const { campaign, plan, problem } = prepareCampaign(asked, merchantDoc);
  if (problem) return badRequest(res, 422, problem);
  if (plan) {
    const sub = await currentSubscription(merchantDoc).catch(() => null);
    if (sub && sub.endsAtMs > Date.now()) return badRequest(res, 422, "Your subscription already covers this campaign. Please refresh the page to launch it without paying.");
    if (plan.mode === "cart") {
      if (!TERMS_VERSION_RE.test(asked.termsVersion)) {
        return badRequest(res, 422, "Please refresh the page, then agree to the GiN Campaign Terms before you pay.");
      }
      campaign.terms = { version: asked.termsVersion, agreedAtMs: Date.now() };
    }
  }
  if (!campaign.category) return badRequest(res, 422, "campaign.category is required.");
  if (!returnUrl || typeof returnUrl !== "string") {
    return badRequest(res, 422, "returnUrl is required — the campaign page's own window.location (origin + pathname).");
  }

  try {
    const stripe = new Stripe(STRIPE_SECRET_KEY.value());
    const { amountSmallestUnit, currency } = computeCampaignPrice(campaign);
    if (!(amountSmallestUnit > 0)) {
      return badRequest(res, 422, "Computed campaign price was 0 — check pricingModel/pricing fields on the request.");
    }

    // Stripe metadata values cap at 500 characters — merchant-portal's
    // campaign payload (nested criteria/filters/pricing) regularly exceeds
    // that, which would make session.create throw before any checkout ever
    // starts (silently, from the merchant's side — exactly the "nothing
    // happens, no network call" symptom reported). Stashing the payload in
    // Firestore and passing only its short doc id through metadata avoids
    // the limit regardless of campaign size.
    const pendingRef = await db.collection("pendingCampaignCheckouts").add({
      campaign,
      plan,
      merchant: merchantForOffers(merchantDoc),
      amountSmallestUnit,
      createdAtMs: Date.now(),
    });

    const session = await stripe.checkout.sessions.create({
      ui_mode: "hosted_page",
      mode: "payment",
      billing_address_collection: "auto",
      phone_number_collection: { enabled: false },
      automatic_tax: { enabled: false },
      allow_promotion_codes: false,
      submit_type: "auto",
      integration_identifier: "hosted_mobile_app_0001",
      origin_context: "mobile_app",
      customer_email: campaign.merchantEmail,
      success_url: `${returnUrl}?stripe=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${returnUrl}?stripe=cancel`,
      line_items: [
        {
          price_data: {
            currency,
            unit_amount: amountSmallestUnit,
            product_data: {
              name: `${campaign.tier || campaign.tierLabel || "Campaign"} — ${campaign.businessName}`,
              description: `${campaign.category} campaign, ${Array.isArray(campaign.criteria) ? campaign.criteria.length : 0} criteria, ${campaign.duration || ""}`.trim(),
            },
          },
          quantity: 1,
        },
      ],
      metadata: {
        pendingCampaignId: pendingRef.id,
      },
    });

    return res.status(200).json({ success: true, url: session.url });
  } catch (e) {
    console.error("createCampaignCheckout failed", e);
    return badRequest(res, 500, "Could not start checkout.");
  }
});

// =============================================================================
// Records a paid campaign and sends its offers. Two callers race to get here:
// stripeWebhook, and the merchant's own page coming back from Stripe. Either
// can arrive first, twice, or not at all, so:
//
//  - campaigns/{Stripe session id} is the one record of the order, and
//    whoever sets it to "sending" does the work;
//  - every offer's ID is worked out from the order, line and shopper, so a
//    second attempt after a crash can't send anyone the same offer twice;
//  - a failed attempt is marked "failed", and Stripe calls the webhook again.
// =============================================================================
const SENDING_TIMEOUT_MS = 6 * 60 * 1000; // a bit over the function's own time limit

/** `session` must come from Stripe itself, not from a request. Returns the campaign record, or null if unknown. */
async function runPaidCampaign(session, { refresh } = {}) {
  if (session.payment_status !== "paid") return null;
  const ref = db.collection("campaigns").doc(session.id);
  const pendingId = session.metadata && session.metadata.pendingCampaignId;
  if (!pendingId) return null;
  const pendingRef = db.collection("pendingCampaignCheckouts").doc(pendingId);

  const claim = await db.runTransaction(async (tx) => {
    const [mineSnap, pendingSnap] = [await tx.get(ref), await tx.get(pendingRef)];
    const mine = mineSnap.data(), now = Date.now();
    const busy = mine && mine.status === "sending" && now - mine.sendingAtMs < SENDING_TIMEOUT_MS;
    if (!pendingSnap.exists || busy || (mine && !["sending", "failed", "scheduled"].includes(mine.status))) return { record: mine || null };
    const { campaign, plan: asked, merchant } = pendingSnap.data();
    const createdAtMs = mine ? mine.createdAtMs : now;
    // Campaigns not sent yet, and when each is due: its start date at the shop, or right away.
    const done = (mine && mine.results && mine.results.lines) || [];
    const clock = zoneClock(merchantTimeZone(merchant));
    const all = !asked ? [] : asked.lines.map((l, i) => ({ i, at: Math.max(createdAtMs, l.startsOn ? clock.startOfDay(l.startsOn) : 0) }))
      .filter(({ i }) => !done[i] || done[i].sent === null);
    // A subscriber's campaign belongs to the payment covering its start. A
    // refund can leave one that hasn't started without cover: it's cancelled.
    const lines = asked && [...asked.lines], cancelled = [];
    if (asked && campaign.viaSubscription) {
      const payments = (await tx.get(db.collection("subscriptions").where("merchantEmail", "==", campaign.merchantEmail))).docs.map((d) => ({ id: d.id, ...d.data() }));
      const state = (await tx.get(subscriptionRef(campaign.merchantEmail))).data();
      for (const { i, at } of all) {
        const payment = subscription.paymentAt(payments, at);
        if (lines[i].cancelledAtMs) cancelled.push(i); // by the merchant, see cancelCampaign
        else if (!payment && !(state && state.endsAtMs > at)) cancelled.push(i);
        else lines[i] = { ...subscription.capPlan({ lines: [lines[i]] }, state || payment, merchant, now).lines[0], ...(payment && { subscriptionId: payment.id }) };
      }
    }
    const plan = asked && { ...asked, lines }, waiting = all.filter((w) => !cancelled.includes(w.i));
    const due = waiting.filter((w) => w.at <= now), later = waiting.filter((w) => w.at > now);
    if (mine && mine.status === "scheduled" && !due.length && !cancelled.length && !refresh) return { record: mine };
    const first = (list) => Math.min(...list.map((w) => w.at));
    const { pricing, pricingModel, ...fields } = campaign;
    const record = {
      ...fields,
      // The two older campaign pages have no plan: we set those campaigns up by hand.
      status: !plan ? "submitted" : due.length || cancelled.length ? "sending" : "scheduled",
      createdAtMs,
      paid: true,
      stripeSessionId: session.id,
      pendingId,
      amountPaidSmallestUnit: session.amount_total,
      // nextAtMs is what sendDueCampaigns looks for: a start date to come, or a send to finish.
      ...(plan && {
        sendingAtMs: now, nextAtMs: due.length || cancelled.length ? Math.min(now, ...due.map((w) => w.at)) : first(later),
        // A campaign that has already gone out keeps the details it went out with.
        lines: orderLines(plan).map((l, i) => (mine && mine.lines && !all.some((w) => w.i === i) ? mine.lines[i] : l)),
      }),
      ...(mine && mine.results && { results: mine.results }),
    };
    tx.set(ref, record);
    return { record, plan, merchant, due, later, cancelled, nextAtMs: later.length ? first(later) : null, claimed: !plan || due.length > 0 || cancelled.length > 0 };
  });
  if (!claim.claimed) return claim.record;
  if (!claim.plan) {
    await pendingRef.delete();
    return claim.record;
  }

  try {
    const { plan, merchant, record, due, later, cancelled } = claim;
    const [receipts, profiles] = !due.length ? [{ docs: [] }, { docs: [] }] : await Promise.all([
      db.collection("invoices").where("country", "==", merchant.country).where("folder", "==", merchant.category)
        .select("avyayaId", "merchant", "merchantAddress", "createdAtMs", "total", "items", "orderType", "discountCode", "discountPct").get(),
      db.collection("profiles").select("avyayaId", "city", "birthMonth").get(),
    ]);
    const allReceipts = receipts.docs.map((d) => d.data()), allProfiles = profiles.docs.map((d) => d.data());
    // Shoppers are chosen as of the day each campaign starts, not the day it was paid for.
    let totalCustomers = 0;
    const chosen = new Map();
    for (const at of new Set(due.map((d) => d.at))) {
      const group = due.filter((d) => d.at === at);
      const found = chooseAudience({ ...plan, lines: group.map((d) => plan.lines[d.i]) }, merchant, allReceipts, allProfiles, at);
      totalCustomers = found.totalCustomers;
      group.forEach((d, n) => chosen.set(d.i, { at, ...found.lines[n] }));
    }

    const writer = db.bulkWriter();
    const failures = [];
    chosen.forEach(({ at, matched }, i) => {
      const offer = buildOffer(plan.lines[i], merchant, at);
      for (const avyayaId of matched) {
        const id = crypto.createHash("sha256").update(`${session.id}|${i}|${avyayaId}`).digest("hex").slice(0, 40);
        // create, not set: an offer sent by an earlier attempt may already have been used.
        writer.create(db.collection("offers").doc(id), { avyayaId, ...offer })
          .catch((e) => { if (e.code !== 6 /* ALREADY_EXISTS */) failures.push(e); });
      }
    });
    await writer.close();
    if (failures.length) throw failures[0];

    // Counts only. Which shoppers matched stays out of anything a merchant can read.
    const before = (record.results && record.results.lines) || [];
    const done = {
      status: later.length ? "scheduled" : "sent",
      nextAtMs: claim.nextAtMs,
      sentAtMs: Date.now(),
      results: {
        totalCustomers: due.length ? totalCustomers : (record.results && record.results.totalCustomers) || 0,
        // sent is null for a campaign still waiting for its start date.
        lines: plan.lines.map((l, i) => (!chosen.has(i) && !cancelled.includes(i) && before[i]) || {
          name: l.name || l.criteria[0].label, code: l.code, ...(cancelled.includes(i) && { cancelled: true, ...(l.cancelledAtMs && { cancelledBy: "merchant" }) }),
          sent: chosen.has(i) ? chosen.get(i).matched.length : cancelled.includes(i) ? 0 : null, unsupported: chosen.has(i) ? chosen.get(i).unsupported : [],
          discountPct: l.criteria[0].discountPct, capAmount: l.criteria[0].capAmount,
        }),
      },
    };
    await ref.update(done);
    if (!later.length) await pendingRef.delete().catch((e) => console.error("Could not clear pending checkout", pendingId, e));
    console.log(`Campaign ${session.id} sent: ${[...chosen.values()].map((l) => l.matched.length).join(", ")} offers.${later.length ? ` ${later.length} waiting for a start date.` : ""}`);
    return { ...record, ...done };
  } catch (e) {
    await ref.update({ status: "failed" }).catch(() => {});
    throw e;
  }
}

/**
 * Sends the campaigns whose start date has come. Runs twice an hour because a
 * day in India starts on the half hour. Also finishes a send that failed or
 * stopped partway, for up to a week.
 */
exports.sendDueCampaigns = onSchedule({ schedule: "5,35 * * * *", timeoutSeconds: 540, memory: "1GiB", secrets: [STRIPE_SECRET_KEY] }, async () => {
  const now = Date.now();
  const owed = await db.collection("subscriptions").where("refundDue", "==", true).get();
  for (const d of owed.docs) await payRefund(d.id).catch((e) => console.error("Could not refund cancelled subscription", d.id, e));
  const snap = await db.collection("campaigns").where("nextAtMs", "<=", now).where("nextAtMs", ">", now - 7 * 86400000).get();
  for (const d of snap.docs) {
    const o = d.data();
    // The order was paid for before it was recorded, so it's safe to go on with it.
    await runPaidCampaign({ id: d.id, payment_status: "paid", amount_total: o.amountPaidSmallestUnit, metadata: { pendingCampaignId: o.pendingId } })
      .catch((e) => console.error("Could not send due campaign", d.id, e));
  }
});

// =============================================================================
// Subscriptions. merchantSubscriptions/{email} holds when a merchant's
// subscription ends; subscriptions/{Stripe session id} is one payment, and
// keeps a payment from being counted twice. Date rules: subscription.js.
// =============================================================================
const subscriptionRef = (email) => db.collection("merchantSubscriptions").doc(encodeURIComponent(String(email).toLowerCase()));

/** { endsAtMs, endsOn, terms }, which may be over, or null if they never subscribed. */
async function currentSubscription(merchantDoc) {
  return (await subscriptionRef(merchantDoc.email).get()).data() || null;
}

/** `session` must come from Stripe itself. Safe to call more than once. Returns the payment, or null if unpaid. */
async function activateSubscription(session) {
  if (session.payment_status !== "paid") return null;
  const { email, periods, termsVersion, agreedAtMs, cartId } = session.metadata;
  const ref = db.collection("subscriptions").doc(session.id);
  const merchantDoc = (await db.collection("merchants").where("email", "==", email).limit(1).get()).docs[0].data();
  const cartRef = cartId ? db.collection("subscriptionCarts").doc(cartId) : null;
  const cart = cartRef && (await cartRef.get()).data();
  const payment = await db.runTransaction(async (tx) => {
    const [paid, state] = [await tx.get(ref), await tx.get(subscriptionRef(email))];
    if (paid.exists) return paid.data();
    const now = Date.now(), before = state.data();
    const when = subscription.period(Number(periods), before ? before.endsAtMs : 0, merchantDoc, now);
    const terms = { version: termsVersion, agreedAtMs: Number(agreedAtMs) };
    const payment = {
      merchantEmail: email, businessName: merchantDoc.businessName, country: merchantDoc.country, periods: Number(periods),
      ...when, renewal: when.startsAtMs > now, terms, createdAtMs: now, stripeSessionId: session.id, amountPaidSmallestUnit: session.amount_total,
      ...(cart && { chosen: cart.lines }),
    };
    tx.set(ref, payment);
    tx.set(subscriptionRef(email), { merchantEmail: email, endsAtMs: when.endsAtMs, endsOn: when.endsOn, terms });
    return payment;
  });
  if (cart) await cartRef.delete().catch((e) => console.error("Could not clear subscription cart", cartId, e));
  return payment;
}

/** Every payment a merchant has made for a subscription, as [{ id, ...record }]. */
async function subscriptionPayments(email, get = (q) => q.get()) {
  return (await get(db.collection("subscriptions").where("merchantEmail", "==", email))).docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * Takes a refund off a subscription (rules: afterRefund in subscription.js).
 * Offers shoppers already have stay good until the date they show. Campaigns
 * that haven't started are cancelled if nothing covers them any more. Safe to
 * call more than once; `charge` must come from Stripe itself.
 */
async function refundSubscription(session, charge) {
  if (!(await activateSubscription(session))) return;
  const { email } = session.metadata;
  const merchantDoc = (await db.collection("merchants").where("email", "==", email).limit(1).get()).docs[0].data();
  await changePayments(merchantDoc, (payments) => subscription.afterRefund(payments, session.id, charge.amount_refunded, merchantDoc, Date.now()));
  console.log(`Refund on subscription ${session.id} applied.`);
}

/**
 * Saves the payments that `change(payments, campaigns)` returns, then brings
 * the end date, the Campaign table and waiting campaigns into line. `change`
 * may throw to stop. Launches read the same records, so one can't slip in.
 */
async function changePayments(merchantDoc, change) {
  const { email } = merchantDoc;
  await db.runTransaction(async (tx) => {
    const payments = await subscriptionPayments(email, (q) => tx.get(q)), state = (await tx.get(subscriptionRef(email))).data();
    const campaigns = await subscribedCampaigns(merchantDoc, (q) => tx.get(q));
    const changes = change(payments, campaigns);
    const now = payments.map((p) => changes.find((c) => c.id === p.id) || p);
    for (const { id, ...record } of changes) tx.set(db.collection("subscriptions").doc(id), record);
    if (changes.length) {
      const last = now.reduce((a, b) => (b.endsAtMs > a.endsAtMs ? b : a));
      tx.set(subscriptionRef(email), { ...state, merchantEmail: email, endsAtMs: last.endsAtMs, endsOn: last.endsOn });
    }
  });
  // Every row, not just the changed ones, so a retry after a failure here catches up.
  for (const { id, ...record } of await subscriptionPayments(email)) await campaignTable.saveSubscription(id, record);
  const orders = await db.collection("campaigns").where("merchantEmail", "==", email).get();
  for (const d of orders.docs) {
    const o = d.data();
    if (o.viaSubscription && o.status === "scheduled") await runPaidCampaign(subscribedOrder(d.id), { refresh: true });
  }
}

/** When a merchant's subscription campaigns run, leaving out cancelled ones. */
async function subscribedCampaigns(merchantDoc, get = (q) => q.get()) {
  const snap = await get(db.collection("campaigns").where("merchantEmail", "==", merchantDoc.email));
  return snap.docs.flatMap((d) => subscription.campaignTimes(d.data(), merchantDoc, Date.now()));
}

/** Sends back the money for a period its merchant cancelled. Safe to repeat: Stripe pays a refund once per key. */
async function payRefund(id) {
  const ref = db.collection("subscriptions").doc(id), payment = (await ref.get()).data();
  if (!payment || !payment.refundDue) return;
  const stripe = new Stripe(STRIPE_SECRET_KEY.value());
  const session = await stripe.checkout.sessions.retrieve(id);
  // No amount means everything not refunded yet.
  await stripe.refunds.create({ payment_intent: session.payment_intent, metadata: { reason: "Cancelled by the merchant" } }, { idempotencyKey: "cancel_" + id })
    .catch((e) => { if (e.code !== "charge_already_refunded") throw e; });
  await ref.update({ refundDue: false });
}

// =============================================================================
// The "Campaign table" (campaignTable.js), kept up to date by the database
// itself. A problem here can't stop a payment or a launch, and is retried.
// =============================================================================
const campaignTable = require("./campaignTable")(db);
exports.campaignTableCheckout = onDocumentCreated({ document: "pendingCampaignCheckouts/{id}", retry: true }, (event) =>
  campaignTable.saveCheckout(event.params.id, event.data.data()));
exports.campaignTableCampaign = onDocumentWritten({ document: "campaigns/{id}", retry: true }, (event) =>
  campaignTable.saveCampaign(event.params.id));
exports.campaignTableSubscription = onDocumentCreated({ document: "subscriptions/{id}", retry: true }, (event) =>
  campaignTable.saveSubscription(event.params.id, event.data.data()));

/**
 * The orders with campaigns a subscription payment covers, oldest first.
 * Orders from before campaigns kept their payment's ID go by launch date.
 */
async function ordersUnder(payment) {
  const snap = await db.collection("campaigns").where("merchantEmail", "==", payment.merchantEmail).get();
  return snap.docs.map((d) => d.data())
    .filter((o) => o.viaSubscription && Array.isArray(o.lines) && (o.lines.some((l) => l.subscriptionId)
      ? o.lines.some((l) => l.subscriptionId === payment.stripeSessionId)
      : o.createdAtMs >= payment.startsAtMs && o.createdAtMs <= payment.endsAtMs))
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
}

/** A subscription payment with its campaigns, for the order summary. */
async function subscriptionOrder(payment) {
  return subscriptionSummary(payment, await ordersUnder(payment));
}

/** Campaigns and parameters already used in the running subscription, so the page can remind them. Never fails: it's only a reminder. */
async function usedThisCycle(merchantDoc) {
  try {
    const payment = await runningPayment(merchantDoc);
    if (!payment) return [];
    return (await ordersUnder(payment)).flatMap((o) => o.lines
      .filter((l, i) => (!l.subscriptionId || l.subscriptionId === payment.stripeSessionId) && !(o.results && o.results.lines[i] && o.results.lines[i].cancelled))
      .map((l) => ({ name: l.name, launchedAtMs: o.createdAtMs, criteria: l.criteria })));
  } catch (e) {
    console.error("usedThisCycle failed", e);
    return [];
  }
}

/** The payment that covers today, or undefined. */
async function runningPayment(merchantDoc) {
  return subscription.paymentAt(await subscriptionPayments(merchantDoc.email), Date.now());
}

exports.subscriptionStatus = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  try {
    const sub = await currentSubscription(merchantDoc);
    const now = Date.now(), active = !!sub && sub.endsAtMs > now;
    const campaigns = active ? await subscribedCampaigns(merchantDoc) : [];
    const periods = (active ? await subscriptionPayments(merchantDoc.email) : []).sort((a, b) => a.startsAtMs - b.startsAtMs)
      .map((p, _, all) => ({
        ...subscription.paidPeriod(p, merchantDoc, now), amount: p.amountPaidSmallestUnit / 100, paymentId: p.id, renewal: subscription.isRenewal(p),
        cantCancel: subscription.cancelProblem(all, p.id, campaigns, merchantDoc, now),
      }))
      .filter((p) => p.state === "Active" || p.state === "Upcoming");
    return res.status(200).json({
      success: true, price: subscription.PRICE[merchantDoc.country] || null, days: subscription.DAYS, noticeDays: subscription.NOTICE_DAYS,
      // Where 30 days bought now would start and end. A list, as pages opened before today expect.
      nextStartsOn: subscription.paidPeriod({ ...subscription.period(1, sub ? sub.endsAtMs : 0, merchantDoc, now), amountPaidSmallestUnit: 1 }, merchantDoc, now).startsOn,
      ends: Array.from({ length: subscription.MAX_PERIODS }, (_, i) => subscription.period(i + 1, sub ? sub.endsAtMs : 0, merchantDoc, Date.now()).endsOn),
      used: active ? await usedThisCycle(merchantDoc) : [], periods,
      active, endsAtMs: sub ? sub.endsAtMs : null, endsOn: sub ? sub.endsOn : null,
    });
  } catch (e) {
    console.error("subscriptionStatus failed", e);
    return badRequest(res, 500, "Couldn't check your subscription.");
  }
});

exports.createSubscriptionCheckout = onRequest({ cors: true, invoker: "public", secrets: [STRIPE_SECRET_KEY] }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  const { periods, termsVersion, returnUrl, cart } = req.body || {};
  const price = subscription.PRICE[merchantDoc.country];
  if (!price || !["Food", "Groceries"].includes(merchantDoc.category)) return badRequest(res, 422, "Subscriptions aren't available for your business yet.");
  if (!Number.isInteger(periods) || periods < 1 || periods > subscription.MAX_PERIODS) return badRequest(res, 422, "Each payment is for 30 days. Please refresh the page and try again.");
  if (!TERMS_VERSION_RE.test(termsVersion)) return badRequest(res, 422, "Please agree to the GiN Campaign Terms before you pay.");
  if (!returnUrl || typeof returnUrl !== "string") return badRequest(res, 422, "returnUrl is required.");
  try {
    // The campaigns in their cart, for the order summary only: nothing launches
    // from here, so a cart that can't be read never stops the purchase.
    let cartId = "";
    if (Array.isArray(cart) && cart.length) {
      const { plan } = readPlan({ mode: "cart", lines: cart.map((l) => ({ ...l, code: "AVY-AAA-AAA-1-01-01" })) }, merchantDoc, Date.now());
      if (plan) cartId = (await db.collection("subscriptionCarts").add({ lines: orderLines(plan).map(({ code, startsOn, validUntil, ...l }) => l), createdAtMs: Date.now() })).id;
    }
    const session = await new Stripe(STRIPE_SECRET_KEY.value()).checkout.sessions.create({
      mode: "payment",
      customer_email: merchantDoc.email,
      success_url: `${returnUrl}?stripe=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${returnUrl}?stripe=cancel`,
      line_items: [{
        price_data: {
          currency: "cad", unit_amount: price * 100,
          product_data: { name: `GiN campaign subscription, ${subscription.DAYS} days`, description: `Unlimited campaigns for ${merchantDoc.businessName}. Doesn't renew by itself.` },
        },
        quantity: periods,
      }],
      metadata: { kind: "subscription", email: merchantDoc.email, periods: String(periods), termsVersion, agreedAtMs: String(Date.now()), cartId },
    });
    return res.status(200).json({ success: true, url: session.url });
  } catch (e) {
    console.error("createSubscriptionCheckout failed", e);
    return badRequest(res, 500, "Could not start checkout.");
  }
});

// A subscriber's campaign goes through runPaidCampaign like any other. Its
// order ID starts with "gs_" and doubles as the pending document's ID; only
// launchSubscribedCampaign creates one, after checking the subscription.
const subscribedOrder = (id) => ({ id, payment_status: "paid", amount_total: 0, metadata: { pendingCampaignId: id } });

/** Launches a campaign covered by a running subscription. */
exports.launchSubscribedCampaign = onRequest({ cors: true, invoker: "public", timeoutSeconds: 300, memory: "1GiB" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  const { campaign, plan, problem } = prepareCampaign(req.body && req.body.campaign, merchantDoc, { subscriber: true });
  if (problem || !plan) return badRequest(res, 422, problem || "Please set up your campaign again.");
  // One order per saved submission, so trying again after a lost connection can't send the offers twice.
  const submissionId = String(req.body.campaign.submissionId || "");
  if (!submissionId) return badRequest(res, 422, "Please set up your campaign again.");
  const id = "gs_" + crypto.createHash("sha256").update(`${merchantDoc.email}|${submissionId}`).digest("hex").slice(0, 32);
  try {
    if ((await db.collection("campaigns").doc(id).get()).exists) return res.status(200).json({ success: true, sessionId: id });
    const sub = await currentSubscription(merchantDoc), now = Date.now();
    if (!sub || sub.endsAtMs <= now) return badRequest(res, 422, "Your subscription has ended. Please refresh the page to renew it or pay for this campaign.");
    if (plan.lines.some((l) => l.startsOn && l.startsOn > sub.endsOn)) return badRequest(res, 422, "Your subscription ends before one of these campaigns starts. Please choose an earlier start date, or renew your subscription.");
    await db.collection("pendingCampaignCheckouts").doc(id).set({
      campaign: { ...campaign, viaSubscription: true, terms: sub.terms },
      plan: subscription.capPlan(plan, sub, merchantDoc, now),
      merchant: merchantForOffers(merchantDoc),
      createdAtMs: now,
    });
  } catch (e) {
    console.error("launchSubscribedCampaign failed", e);
    return badRequest(res, 500, "Couldn't launch your campaign. Please try again.");
  }
  // From here the order exists. If sending fails, the page's next request for the result tries again.
  await runPaidCampaign(subscribedOrder(id)).catch((e) => console.error("Could not send subscribed campaign", id, e));
  return res.status(200).json({ success: true, sessionId: id });
});

class Refusal extends Error {} // its message is for the merchant

/** Cancels a paid period and refunds it. Rules: cancelProblem in subscription.js. */
exports.cancelSubscription = onRequest({ cors: true, invoker: "public", secrets: [STRIPE_SECRET_KEY], timeoutSeconds: 300, memory: "1GiB" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  const id = String((req.body && req.body.paymentId) || "");
  if (!ORDER_ID_RE.test(id)) return badRequest(res, 422, "paymentId is required.");
  let refund = 0, again = false;
  try {
    await changePayments(merchantDoc, (payments, campaigns) => {
      const now = Date.now(), paid = payments.find((p) => p.id === id);
      if (!paid) throw new Refusal("We couldn't find that payment.");
      again = !!paid.cancelledAtMs; // a second click, or a retry after a lost connection
      refund = (again ? paid.cancelRefundSmallestUnit : paid.amountPaidSmallestUnit - (paid.refundedSmallestUnit || 0)) / 100;
      if (again) return [];
      const problem = subscription.cancelProblem(payments, id, campaigns, merchantDoc, now);
      if (problem) throw new Refusal(problem);
      return subscription.afterRefund(payments, id, paid.amountPaidSmallestUnit, merchantDoc, now)
        .map((p) => (p.id === id ? { ...p, cancelledAtMs: now, cancelRefundSmallestUnit: Math.round(refund * 100), refundDue: true } : p));
    });
  } catch (e) {
    if (e instanceof Refusal) return badRequest(res, 422, e.message);
    console.error("cancelSubscription failed", id, e);
    return badRequest(res, 500, "Couldn't cancel. Please try again.");
  }
  // The cancellation stands from here. If Stripe can't be reached, sendDueCampaigns tries the refund again.
  await payRefund(id).catch((e) => console.error("Could not refund cancelled subscription yet", id, e));
  return res.status(200).json({ success: true, refund });
});

/** Cancels one subscription campaign that hasn't started. `line` is its place in the order, from 0. */
exports.cancelCampaign = onRequest({ cors: true, invoker: "public", timeoutSeconds: 300, memory: "1GiB" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  const id = String((req.body && req.body.orderId) || ""), line = req.body && req.body.line;
  if (!ORDER_ID_RE.test(id) || !Number.isInteger(line)) return badRequest(res, 422, "orderId and line are required.");
  try {
    await db.runTransaction(async (tx) => {
      const order = (await tx.get(db.collection("campaigns").doc(id))).data();
      if (!order || order.merchantEmail !== merchantDoc.email || !order.viaSubscription || !order.lines || !order.lines[line]) throw new Refusal("We couldn't find that campaign.");
      const done = order.results && order.results.lines[line];
      if (done && done.cancelled) return;
      const starts = zoneClock(merchantTimeZone(merchantDoc)).startOfDay(order.lines[line].startsOn || "1970-01-01");
      if ((done && done.sent !== null) || starts <= Date.now()) throw new Refusal("This campaign has already started, so it can't be cancelled.");
      if (order.status !== "scheduled") throw new Refusal("Another campaign in this order is being sent. Please try again in a few minutes.");
      const ref = db.collection("pendingCampaignCheckouts").doc(order.pendingId), pending = (await tx.get(ref)).data();
      const lines = pending.plan.lines.map((l, i) => (i === line ? { ...l, cancelledAtMs: Date.now() } : l));
      tx.set(ref, { ...pending, plan: { ...pending.plan, lines } });
    });
    await runPaidCampaign(subscribedOrder(id), { refresh: true });
    return res.status(200).json({ success: true });
  } catch (e) {
    if (e instanceof Refusal) return badRequest(res, 422, e.message);
    console.error("cancelCampaign failed", id, line, e);
    return badRequest(res, 500, "Couldn't cancel the campaign. Please try again.");
  }
});

/** The merchant's next campaign number, used in its discount codes. */
exports.nextCampaignNumber = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  try {
    const snap = await db.collection("campaigns").where("merchantEmail", "==", merchantDoc.email).count().get();
    return res.status(200).json({ success: true, number: snap.data().count + 1 });
  } catch (e) {
    console.error("nextCampaignNumber failed", e);
    return badRequest(res, 500, "Couldn't prepare your campaign — try again.");
  }
});

const ORDER_ID_RE = /^(cs|gs)_[A-Za-z0-9_]{10,200}$/;

/**
 * What happened to a campaign, for the page the merchant returns to after
 * paying. Also sends it if the webhook hasn't yet. 202 means "still sending,
 * ask again".
 */
exports.campaignResult = onRequest(
  { cors: true, invoker: "public", secrets: [STRIPE_SECRET_KEY], timeoutSeconds: 300, memory: "1GiB" },
  async (req, res) => {
    if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
    const merchantDoc = await authenticateMerchant(req, res);
    if (!merchantDoc) return;
    const sessionId = String((req.body && req.body.sessionId) || "");
    if (!ORDER_ID_RE.test(sessionId)) return badRequest(res, 422, "sessionId is required.");
    const NOT_FOUND = "We couldn't find that payment.";

    let record;
    try {
      record = (await db.collection("campaigns").doc(sessionId).get()).data();
      if (record && record.merchantEmail !== merchantDoc.email) return badRequest(res, 404, NOT_FOUND);
      if (!record || record.status !== "sent") {
        const session = sessionId.startsWith("gs_") ? subscribedOrder(sessionId)
          : await new Stripe(STRIPE_SECRET_KEY.value()).checkout.sessions.retrieve(sessionId);
        if (session.metadata && session.metadata.kind === "subscription") {
          const payment = session.metadata.email === merchantDoc.email && (await activateSubscription(session));
          if (!payment) return badRequest(res, 404, NOT_FOUND);
          return res.status(200).json({ success: true, status: "sent", summary: await subscriptionOrder(payment) });
        }
        const pendingId = session.metadata && session.metadata.pendingCampaignId;
        if (!record) {
          const pending = pendingId && (await db.collection("pendingCampaignCheckouts").doc(pendingId).get()).data();
          if (!pending || pending.campaign.merchantEmail !== merchantDoc.email) return badRequest(res, 404, NOT_FOUND);
        }
        record = await runPaidCampaign(session);
        if (!record) return badRequest(res, 404, NOT_FOUND);
      }
      if (record.status === "sending") return res.status(202).json({ success: true, status: "sending", summary: campaignSummary(record) });
      return res.status(200).json({ success: true, status: record.status, results: record.results || null, summary: campaignSummary(record) });
    } catch (e) {
      if (e && e.statusCode === 404) return badRequest(res, 404, NOT_FOUND);
      console.error("campaignResult failed", sessionId, e);
      // Paid but not sent yet: they still get to see and keep what they paid for.
      const paid = await ownOrder(sessionId, merchantDoc).catch(() => null);
      return res.status(500).json({ success: false, error: "Your payment went through, but your offers haven't gone out yet. We'll keep trying.", summary: campaignSummary(paid) });
    }
  }
);

/** A merchant's own campaigns and payments, newest first. */
exports.merchantOrders = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  try {
    const mine = async (name) => (await db.collection(name).where("merchantEmail", "==", merchantDoc.email).get()).docs.map((d) => ({ id: d.id, data: d.data() }));
    const [orders, payments] = await Promise.all([mine("campaigns"), mine("subscriptions")]);
    const today = new Date(Date.now()).toLocaleDateString("en-CA", { timeZone: merchantTimeZone(merchantDoc) });
    return res.status(200).json({ success: true, ...merchantHistory(orders, payments, today, merchantDoc, Date.now()) });
  } catch (e) {
    console.error("merchantOrders failed", e);
    return badRequest(res, 500, "Couldn't load your orders.");
  }
});

/** One of this merchant's own paid orders, or null. */
async function ownOrder(sessionId, merchantDoc) {
  const order = (await db.collection("campaigns").doc(sessionId).get()).data();
  return order && order.merchantEmail === merchantDoc.email ? order : null;
}

/** The same summary as a PDF. `sessionId` "current" means the subscription running today. */
exports.downloadCampaignSummary = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  const sessionId = String((req.body && req.body.sessionId) || "");
  if (sessionId !== "current" && !ORDER_ID_RE.test(sessionId)) return badRequest(res, 422, "sessionId is required.");
  try {
    const payment = sessionId === "current" ? await runningPayment(merchantDoc) : (await db.collection("subscriptions").doc(sessionId).get()).data();
    const summary = payment && payment.merchantEmail === merchantDoc.email ? await subscriptionOrder(payment)
      : sessionId === "current" ? null : campaignSummary(await ownOrder(sessionId, merchantDoc));
    if (!summary) return badRequest(res, 404, "We couldn't find that payment.");
    const pdf = await campaignSummaryPdf(summary, merchantDoc);
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="GiN-order-summary.pdf"`);
    return res.status(200).send(pdf);
  } catch (e) {
    console.error("downloadCampaignSummary failed", sessionId, e);
    return badRequest(res, 500, "Couldn't prepare your summary. Please try again.");
  }
});

// =============================================================================
// POST /stripeWebhook — Stripe telling us a campaign was paid for. Mirrors
// squareWebhook's signature-verification discipline.
// =============================================================================
exports.stripeWebhook = onRequest({ cors: true, secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET], timeoutSeconds: 300, memory: "1GiB" }, async (req, res) => {
  const stripe = new Stripe(STRIPE_SECRET_KEY.value());
  const signature = req.headers["stripe-signature"];

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, signature, STRIPE_WEBHOOK_SECRET.value());
  } catch (e) {
    console.error("Stripe webhook signature verification failed", e.message);
    return res.status(400).json({ received: false });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    try {
      const record = session.metadata && session.metadata.kind === "subscription" ? await activateSubscription(session) : await runPaidCampaign(session);
      if (!record) console.error("Stripe session", session.id, "has no matching order");
    } catch (e) {
      // Anything but a 2xx makes Stripe try again later, for up to three days.
      console.error("Could not send campaign for Stripe session", session.id, e);
      return res.status(500).json({ received: false });
    }
  }

  if (event.type === "charge.refunded") {
    const charge = event.data.object;
    try {
      const [session] = charge.payment_intent ? (await stripe.checkout.sessions.list({ payment_intent: charge.payment_intent, limit: 1 })).data : [];
      if (session && session.metadata && session.metadata.kind === "subscription") await refundSubscription(session, charge);
    } catch (e) {
      console.error("Could not apply refund for Stripe charge", charge.id, e);
      return res.status(500).json({ received: false });
    }
  }

  return res.status(200).json({ received: true });
});

// Reassembles one invoice into the base digital-invoice stencil (PDF) — see
// receiptPdf.js. Called on demand, only when a customer actually taps
// Download/Share in the app; nothing is pre-generated or stored, so this
// adds zero ongoing storage cost. Works identically for every merchant/POS
// since it only reads the same normalized invoice record every POS
// integration already writes via receiveInvoice — no Clover-specific (or
// any other POS-specific) logic here at all.
exports.generateReceiptPdf = onRequest({ cors: true }, async (req, res) => {
  const invoiceId = String(req.query.id || "").trim();
  if (!invoiceId) return badRequest(res, 422, "id is required (the invoice's Firestore document id).");

  const snap = await db.collection("invoices").doc(invoiceId).get();
  if (!snap.exists) return badRequest(res, 404, "No invoice found with that id.");

  try {
    const pdf = await buildReceiptPdfBuffer(snap.data());
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="invoice-${invoiceId}.pdf"`);
    res.status(200).send(pdf);
  } catch (e) {
    console.error("Could not generate receipt PDF for", invoiceId, e);
    return badRequest(res, 500, "Could not generate the invoice PDF.");
  }
});

// Campaign purchase invoice (Avyaya -> merchant) for merchant-portal's
// "Download Invoice" button, shown right after a campaign payment succeeds.
// Takes the campaign summary directly in the POST body rather than looking
// up a Firestore doc — see campaignInvoicePdf.js for why (the `campaigns`
// doc is written asynchronously by stripeWebhook and may not exist yet by
// the time the merchant is back on this page).
exports.generateCampaignInvoicePdf = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const data = req.body || {};
  if (!data.businessName) return badRequest(res, 422, "businessName is required.");

  try {
    const pdf = await buildCampaignInvoicePdfBuffer(data);
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="campaign-invoice-${data.discountCode || Date.now()}.pdf"`);
    res.status(200).send(pdf);
  } catch (e) {
    console.error("Could not generate campaign invoice PDF", e);
    return badRequest(res, 500, "Could not generate the invoice PDF.");
  }
});

// =============================================================================
// Campaign submission record — saved BEFORE payment
// =============================================================================
// The merchant-portal flow used to go straight from "Submit Campaign" to the
// Stripe redirect, which left no record of what was submitted if the merchant
// abandoned checkout, and gave them nothing to keep. These two endpoints add
// that record:
//
//   submitCampaignForm        writes campaignSubmissions/{id}, server-stamped
//   downloadCampaignSubmission serves it back as PDF or CSV
//
// Written server-side rather than straight from the page, for two reasons:
// the timestamp must be the server's (a client clock is not evidence of when
// something was submitted), and campaignSubmissions then needs no client
// write permission at all.
//
// This is explicitly NOT a payment record. status stays
// "submitted_awaiting_payment" until stripeWebhook writes the paid campaign;
// nothing here can mark a submission paid.
const { buildCampaignSubmissionPdfBuffer, buildCampaignSubmissionCsv } = require("./campaignSubmissionDoc");

/** AVY-SUB-<ALPHA3>-<YYYYMMDD>-<6 random> — sortable, and readable over the phone. */
function submissionReference(businessName, at) {
  const alpha3 = String(businessName || "").replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase().padEnd(3, "X");
  const d = at.toISOString().slice(0, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `AVY-SUB-${alpha3}-${d}-${rand}`;
}

exports.submitCampaignForm = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return; // response already sent

  const body = req.body || {};
  const criteria = Array.isArray(body.criteria) ? body.criteria : [];
  if (!criteria.length) return badRequest(res, 422, "At least one campaign parameter is required.");

  const now = new Date();
  const reference = submissionReference(merchantDoc.businessName, now);

  // Built from the MERCHANT DOC, not from the request, wherever the server
  // already knows the answer — a page cannot claim to be another business.
  const submission = {
    reference,
    submittedAtMs: now.getTime(),
    submittedAt: admin.firestore.Timestamp.fromDate(now),
    status: "submitted_awaiting_payment",

    merchantEmail: merchantDoc.email || null,
    businessName: merchantDoc.businessName || null,
    category: merchantDoc.category || null,
    country: merchantDoc.country || null,
    city: merchantDoc.city || null,
    address: merchantDoc.address || null,
    currencySymbol: (merchantDoc.country || "India") === "India" ? "₹" : "$",

    mode: body.mode === "simple" ? "simple" : "dense",
    tier: body.tier || null,
    tierLabel: body.tierLabel || null,
    duration: body.duration || null,
    validUntil: body.validUntil || null,
    filters: body.filters || null,
    manualCriteria: Array.isArray(body.manualCriteria) ? body.manualCriteria : [],
    discountCodes: Array.isArray(body.discountCodes) ? body.discountCodes : [],
    priceDisplay: body.priceDisplay || null,
    pricing: body.pricing || null,
    criteria: criteria.map((c) => ({
      label: String(c.label || ""),
      value: c.value == null ? null : String(c.value),
      discountPct: Number.isFinite(Number(c.discountPct)) ? Number(c.discountPct) : null,
      capAmount: Number.isFinite(Number(c.capAmount)) ? Number(c.capAmount) : null,
      code: c.code || null,
    })),
  };

  try {
    const ref = await db.collection("campaignSubmissions").add(submission);
    console.log(`Campaign submission ${reference} (${ref.id}) saved for ${submission.businessName} — ${criteria.length} parameter(s), awaiting payment.`);
    return res.status(200).json({
      success: true,
      submissionId: ref.id,
      reference,
      submittedAtMs: submission.submittedAtMs,
    });
  } catch (e) {
    console.error("Could not save campaign submission", e);
    return badRequest(res, 500, "Could not save the submission.");
  }
});

exports.downloadCampaignSubmission = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return; // response already sent

  const id = String((req.method === "GET" ? req.query.id : req.body && req.body.id) || "").trim();
  const format = String((req.method === "GET" ? req.query.format : req.body && req.body.format) || "pdf").toLowerCase();
  if (!id) return badRequest(res, 422, "id is required.");
  if (!["pdf", "csv"].includes(format)) return badRequest(res, 422, "format must be pdf or csv.");

  try {
    const snap = await db.collection("campaignSubmissions").doc(id).get();
    if (!snap.exists) return badRequest(res, 404, "No such submission.");
    const sub = snap.data();
    // A valid key for merchant A must not fetch merchant B's submission.
    if ((sub.merchantEmail || "") !== (merchantDoc.email || "")) {
      return badRequest(res, 403, "That submission belongs to another account.");
    }

    const base = `campaign-submission-${sub.reference || id}`;
    if (format === "csv") {
      res.set("Content-Type", "text/csv; charset=utf-8");
      res.set("Content-Disposition", `attachment; filename="${base}.csv"`);
      return res.status(200).send(buildCampaignSubmissionCsv(sub));
    }
    const pdf = await buildCampaignSubmissionPdfBuffer(sub);
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="${base}.pdf"`);
    return res.status(200).send(pdf);
  } catch (e) {
    console.error("Could not build campaign submission download", e);
    return badRequest(res, 500, "Could not build the download.");
  }
});

// =============================================================================
// DEMO: privacy-preserving booking verification — see "Avyaya -
// Privacy-Preserving Booking Verification.docx" for the full design. Three
// endpoints, mirroring the doc's data model exactly:
//   demoVerifyLicense        -> writes licenseVerifications/{avyayaId}
//   createBookingAttestation -> reads it, issues a signed, booking-scoped,
//                                short-lived token (what the QR encodes)
//   verifyBookingAttestation -> what a merchant's scan calls
// =============================================================================

// Stands in for Phase 1's "manual review" — a real check belongs here before
// this ever handles a real license. Demo-only: anyone can call this for any
// avyayaId, which is fine for a prototype and would never ship this way.
exports.demoVerifyLicense = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const avyayaId = String((req.body || {}).avyayaId || "").trim();
  if (!avyayaId) return badRequest(res, 422, "avyayaId is required.");

  const now = Date.now();
  await db
    .collection("licenseVerifications")
    .doc(avyayaId)
    .set({
      avyayaId,
      status: "valid",
      verificationMethod: "manual_review_demo",
      verifiedAtMs: now,
      expiresAtMs: now + 365 * 24 * 60 * 60 * 1000, // 1 year, same as a real license's rough renewal cadence
    });

  return res.status(200).json({ success: true, avyayaId, status: "valid" });
});

exports.createBookingAttestation = onRequest({ cors: true, secrets: [QR_SIGNING_KEY] }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const { avyayaId, merchantId, bookingId } = req.body || {};
  if (!avyayaId || !merchantId || !bookingId) {
    return badRequest(res, 422, "avyayaId, merchantId, and bookingId are all required.");
  }

  const verifSnap = await db.collection("licenseVerifications").doc(avyayaId).get();
  const verif = verifSnap.exists ? verifSnap.data() : null;
  const now = Date.now();
  if (!verif || verif.status !== "valid" || (verif.expiresAtMs && verif.expiresAtMs < now)) {
    return badRequest(res, 403, "No valid license verification on file for this avyayaId — verify first.");
  }

  const expiresAtMs = now + ATTESTATION_TTL_MS;
  const ref = await db.collection("bookingAttestations").add({
    avyayaId,
    merchantId,
    bookingId,
    licenseValid: true,
    createdAtMs: now,
    expiresAtMs,
  });

  const token = encodeToken({ id: ref.id, avyayaId, merchantId, bookingId, exp: expiresAtMs }, QR_SIGNING_KEY.value());
  return res.status(200).json({ success: true, token, expiresAtMs });
});

exports.verifyBookingAttestation = onRequest({ cors: true, secrets: [QR_SIGNING_KEY] }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const token = (req.body || {}).token;
  if (!token) return badRequest(res, 422, "token is required.");

  const decoded = decodeToken(token, QR_SIGNING_KEY.value());
  if (!decoded.ok) return res.status(200).json({ valid: false, reason: decoded.reason });

  const { id, avyayaId, merchantId, bookingId, exp } = decoded.payload;
  if (Date.now() > exp) {
    return res.status(200).json({ valid: false, reason: "Token has expired — ask the customer to reopen their QR." });
  }

  const snap = await db.collection("bookingAttestations").doc(id).get();
  if (!snap.exists) {
    return res.status(200).json({ valid: false, reason: "No matching booking attestation on file." });
  }
  const record = snap.data();
  if (record.merchantId !== merchantId || record.bookingId !== bookingId || record.avyayaId !== avyayaId) {
    return res.status(200).json({ valid: false, reason: "Token doesn't match the record it claims to." });
  }

  // The merchant-facing response, by design: a yes/no and the booking id —
  // never the customer's real name, license number, or avyayaId's full identity.
  return res.status(200).json({ valid: true, bookingId, licenseValid: !!record.licenseValid });
});

// =============================================================================
// POST /createProfile: the last step of signing up in the app. Auth is the
// new account's own Firebase ID token. The ID is made here and checked against
// every profile and receipt, so two accounts can never share one. Asking again
// returns the profile already there.
//
// The app also asks when it logs in and finds no profile. The first accounts
// were stored under a short user name, which firestore.rules can't match to
// its owner. Theirs is moved to their email, with its ID and everything in it,
// once they have shown the email is theirs.
// =============================================================================
exports.createProfile = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const m = (req.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return badRequest(res, 401, "Missing Firebase ID token.");
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1].trim());
  } catch {
    return badRequest(res, 401, "Invalid or expired sign-in token.");
  }
  const email = String(decoded.email || "").trim().toLowerCase();
  if (!email) return badRequest(res, 401, "Signed-in account has no email.");
  const ref = db.collection("profiles").doc(email);
  try {
    const profile = await db.runTransaction(async (tx) => {
      const mine = await tx.get(ref);
      if (mine.exists) return mine.data();
      const old = (await tx.get(db.collection("profiles").where("email", "==", email))).docs.sort((a, b) => (b.data().createdAtMs || 0) - (a.data().createdAtMs || 0))[0];
      if (old) {
        if (!decoded.email_verified) return null;
        const record = { ...old.data(), movedFrom: old.id };
        tx.set(ref, record);
        tx.delete(old.ref);
        console.log(`Moved profile ${old.id} to its owner's email`);
        return record;
      }
      for (let tries = 0; tries < 5; tries++) {
        const avyayaId = newProfileId();
        const used = async (name) => !(await tx.get(db.collection(name).where("avyayaId", "==", avyayaId).limit(1))).empty;
        if ((await used("profiles")) || (await used("invoices"))) continue;
        const record = { userId: email, email, ...profileFields(req.body), avyayaId, createdAtMs: Date.now() };
        tx.set(ref, record);
        return record;
      }
      throw new Error("No free profile ID found");
    });
    // Null: there is an older profile, and it is theirs once they confirm the email.
    return res.status(200).json({ success: true, profile });
  } catch (e) {
    console.error("createProfile failed", e);
    return badRequest(res, 500, "Couldn't set up your profile. Please try again.");
  }
});

// =============================================================================
// POST /issueTransactionQr — a fresh rotating QR for the signed-in customer.
// Auth: Authorization: Bearer <Firebase ID token> (the mobile app's own
// sign-in). Eligibility comes from the caller's OWN profile doc
// (dynamicQr === true), read server-side — the client never supplies the
// avyayaId, so it can't mint a code for anyone else. See transactionQr.js.
// =============================================================================
exports.issueTransactionQr = onRequest({ cors: true, secrets: [QR_SIGNING_KEY] }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const m = (req.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return badRequest(res, 401, "Missing Firebase ID token.");
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1].trim());
  } catch (e) {
    return badRequest(res, 401, "Invalid or expired sign-in token.");
  }
  const email = String(decoded.email || "").trim().toLowerCase();
  if (!email) return badRequest(res, 401, "Signed-in account has no email.");

  const profSnap = await db.collection("profiles").doc(email).get();
  const prof = profSnap.exists ? profSnap.data() : null;
  if (!prof || !prof.avyayaId) return badRequest(res, 404, "No Avyaya profile for this account.");
  if (prof.dynamicQr !== true) return badRequest(res, 403, "Dynamic QR isn't enabled for this account.");

  const issued = issueTransactionToken(QR_SIGNING_KEY.value());
  // Keyed by the ALIAS, not the customer — that's what makes two codes for
  // the same person unlinkable to anyone holding only the QR. Each is
  // single-use and expires on its own; a previously issued code stays valid
  // until then, so a customer who showed a code moments before a refresh
  // isn't left holding a dead one.
  await db.collection("transactionQrActive").doc(issued.alias).set({
    alias: issued.alias,
    avyayaId: prof.avyayaId,
    nonce: issued.nonce,
    issuedAtMs: Date.now(),
    expiresAtMs: issued.expiresAtMs,
    usedAtMs: null,
    // Native-TTL field. Without a TTL policy on this, the collection grows by
    // one document per code FOREVER — at scale that is the single thing in
    // this design that becomes a real roadblocker, so the field exists from
    // day one. Set a few hours past expiry, not at it, so a late/duplicate
    // webhook can still resolve the alias before it's swept.
    ttlAt: admin.firestore.Timestamp.fromMillis(issued.expiresAtMs + 6 * 60 * 60 * 1000),
  });
  console.log(`Issued rotating QR alias ${issued.alias} (real id withheld from the code itself)`);
  return res.status(200).json({ success: true, alias: issued.alias, token: issued.token, qrValue: issued.qrValue, expiresAtMs: issued.expiresAtMs });
});

// =============================================================================
// Scheduled: refreshSpotlightSponsors — daily Peak-Hours/Festival Spotlight
// refresh. Writes the same country-level doc IDs the original one-time
// scripts/seed-spotlight-sponsors.mjs used, so src/services/spotlightSponsors.ts
// and useActiveSpotlights.ts need no changes — only the content behind those
// docs now actually changes day to day. See scripts/seed-spotlight-daily.mjs
// for the manually-runnable twin of this exact logic (kept in sync by hand;
// this is the one that actually runs, on Cloud Scheduler, once per day).
//
// Daypart: deterministic rotation by day-of-year through a pool of REAL
// merchants per country/window — simulates "one restaurant per window per
// day" until a real paid-reservation system replaces this rotation.
//
// Festival: only writes a sponsor doc for TODAY when today genuinely falls
// in one of HINDU_FESTIVALS_2026's 3-day windows (ported from
// src/data/spotlightConfig.ts's activeFestivalWindow) — writes nothing on a
// day with no active festival, rather than leaving stale data in place.
// =============================================================================
function spotlightMapsUrl(address) {
  return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(address);
}
const SPOTLIGHT_DAYPART_POOLS = {
  India: {
    lunch: [
      { merchantName: "Spice Junction", merchantAddress: "14 Brigade Road, Bengaluru, Karnataka 560025", offerLine: "15% off lunch thali, 11 AM–1 PM — dine in or takeout." },
      { merchantName: "Coastal Curry House", merchantAddress: "88 Linking Road, Bandra West, Mumbai, Maharashtra 400050", offerLine: "15% off lunch specials, 11 AM–1 PM." },
      { merchantName: "Punjabi Tadka", merchantAddress: "21 Connaught Place, New Delhi, Delhi 110001", offerLine: "Buy 1 Get 1 on lunch thalis, 11 AM–1 PM." },
    ],
    dinner: [
      { merchantName: "Spice Junction", merchantAddress: "14 Brigade Road, Bengaluru, Karnataka 560025", offerLine: "20% off tonight, 6–9 PM — dine in or takeout." },
      { merchantName: "Coastal Curry House", merchantAddress: "88 Linking Road, Bandra West, Mumbai, Maharashtra 400050", offerLine: "20% off seafood curries tonight, 6–9 PM." },
      { merchantName: "Punjabi Tadka", merchantAddress: "21 Connaught Place, New Delhi, Delhi 110001", offerLine: "Flat 20% off dinner mains, 6–9 PM." },
    ],
  },
  Canada: {
    lunch: [
      { merchantName: "Maple Leaf Bistro", merchantAddress: "245 Queen Street West, Toronto, ON M5V 1Z4", offerLine: "15% off lunch combos, 11 AM–1 PM." },
      { merchantName: "Rocky Mountain Diner", merchantAddress: "830 17th Avenue SW, Calgary, AB T2T 0A1", offerLine: "15% off lunch plates, 11 AM–1 PM." },
      { merchantName: "Vikasitam", merchantAddress: "460 Columbia St W, Waterloo, Ontario, N2T 0C7", offerLine: "15% off lunch thali, 11 AM–1 PM." },
      { merchantName: "Pacific Grill House", merchantAddress: "1038 Robson Street, Vancouver, BC V6E 1A8", offerLine: "15% off lunch grills, 11 AM–1 PM." },
      { merchantName: "Amma", merchantAddress: "123 Placeholder Street, Toronto, ON M1A 1A1", offerLine: "15% off South & North Indian lunch combos, 11 AM–1 PM." },
    ],
    dinner: [
      { merchantName: "Maple Leaf Bistro", merchantAddress: "245 Queen Street West, Toronto, ON M5V 1Z4", offerLine: "20% off dinner mains, 6–9 PM." },
      { merchantName: "Rocky Mountain Diner", merchantAddress: "830 17th Avenue SW, Calgary, AB T2T 0A1", offerLine: "20% off dinner tonight, 6–9 PM." },
      { merchantName: "Vikasitam", merchantAddress: "460 Columbia St W, Waterloo, Ontario, N2T 0C7", offerLine: "20% off dinner thali, 6–9 PM." },
      { merchantName: "Pacific Grill House", merchantAddress: "1038 Robson Street, Vancouver, BC V6E 1A8", offerLine: "20% off dinner grills, 6–9 PM." },
      { merchantName: "Amma", merchantAddress: "123 Placeholder Street, Toronto, ON M1A 1A1", offerLine: "20% off dinner tonight, 6–9 PM." },
    ],
  },
};
const SPOTLIGHT_HINDU_FESTIVALS_2026 = [
  { name: "Makar Sankranti", date: "2026-01-14" },
  { name: "Vasant Panchami", date: "2026-01-23" },
  { name: "Maha Shivratri", date: "2026-02-15" },
  { name: "Holi", date: "2026-03-04" },
  { name: "Ugadi / Gudi Padwa", date: "2026-03-19" },
  { name: "Ram Navami", date: "2026-03-26" },
  { name: "Hanuman Jayanti", date: "2026-04-02" },
  { name: "Guru Purnima", date: "2026-07-29" },
  { name: "Raksha Bandhan", date: "2026-08-28" },
  { name: "Janmashtami", date: "2026-09-04" },
  { name: "Ganesh Chaturthi", date: "2026-09-14" },
  { name: "Navratri Begins", date: "2026-10-11" },
  { name: "Dussehra", date: "2026-10-20" },
  { name: "Karva Chauth", date: "2026-10-29" },
  { name: "Diwali", date: "2026-11-08" },
  { name: "Chhath Puja", date: "2026-11-15" },
];
const SPOTLIGHT_FESTIVAL_WINDOW_DAYS = 3;
const SPOTLIGHT_FESTIVAL_SPONSOR_POOL = [
  { merchantName: "Ganpati Sweets & Mithai", offerLine: "20% off festive mithai boxes." },
  { merchantName: "Silk & Saree House", offerLine: "Flat ₹500 off festive sarees." },
  { merchantName: "Diya Decor Studio", offerLine: "Buy 2 get 1 free on diyas & rangoli kits." },
];

function spotlightDayOfYear(d) {
  const start = new Date(d.getFullYear(), 0, 0);
  return Math.floor((d - start) / 86400000);
}
function spotlightLocalDateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function spotlightActiveFestivalWindow(todayKey, festivals = SPOTLIGHT_HINDU_FESTIVALS_2026) {
  const [ty, tm, td] = todayKey.split("-").map(Number);
  const today = Date.UTC(ty, tm - 1, td);
  for (const festival of festivals) {
    const [y, m, d] = festival.date.split("-").map(Number);
    const festivalDate = Date.UTC(y, m - 1, d);
    const daysUntil = Math.round((festivalDate - today) / 86400000);
    if (daysUntil >= 0 && daysUntil < SPOTLIGHT_FESTIVAL_WINDOW_DAYS) {
      return { festival, dayIndex: SPOTLIGHT_FESTIVAL_WINDOW_DAYS - 1 - daysUntil, daysUntil };
    }
  }
  return null;
}

exports.refreshSpotlightSponsors = onSchedule(
  { schedule: "17 2 * * *", timeZone: "Etc/UTC" },
  async () => {
    const now = new Date();
    const doy = spotlightDayOfYear(now);
    const todayKey = spotlightLocalDateKey(now);
    console.log(`Spotlight daily refresh for ${todayKey} (day ${doy} of year)`);

    for (const country of Object.keys(SPOTLIGHT_DAYPART_POOLS)) {
      for (const window of Object.keys(SPOTLIGHT_DAYPART_POOLS[country])) {
        const pool = SPOTLIGHT_DAYPART_POOLS[country][window];
        const pick = pool[doy % pool.length];
        const id = `${country}_Food_${window}`;
        await db.collection("spotlightSponsors").doc(id).set({
          kind: "daypart",
          country,
          category: "Food",
          window,
          merchantName: pick.merchantName,
          merchantAddress: pick.merchantAddress,
          locationMapUrl: spotlightMapsUrl(pick.merchantAddress),
          offerLine: pick.offerLine,
          active: true,
          createdAtMs: Date.now(),
        });
        console.log(`  ${id} -> ${pick.merchantName}`);
      }
    }

    const active = spotlightActiveFestivalWindow(todayKey);
    if (active) {
      const pick = SPOTLIGHT_FESTIVAL_SPONSOR_POOL[active.dayIndex % SPOTLIGHT_FESTIVAL_SPONSOR_POOL.length];
      const id = `India_Religion_festival_${todayKey}`;
      await db.collection("spotlightSponsors").doc(id).set({
        kind: "festival",
        country: "India",
        category: "Religion",
        date: todayKey,
        festivalName: active.festival.name,
        merchantName: pick.merchantName,
        offerLine: pick.offerLine,
        active: true,
        createdAtMs: Date.now(),
      });
      console.log(`  Festival active: ${active.festival.name} -> ${id} -> ${pick.merchantName}`);
    } else {
      console.log("  No festival window active today.");
    }
  }
);


// =============================================================================
// Merchant sign-in, server-side.
//
// Why this exists: merchant-portal/index.html signed merchants in by querying
// the merchants collection FROM THE BROWSER and comparing `m.password === pass`
// in JavaScript. That forced two things — the collection had to be readable by
// anyone, and the passwords had to be stored in plaintext. Twenty merchants'
// passwords, their emails, addresses and GSTINs were readable by any stranger
// with the public web API key.
//
// Comparing here instead removes the reason for both. The Admin SDK bypasses
// security rules, so nothing client-side needs read access to `merchants` any
// more, and the stored value can be a scrypt hash.
//
// The response is a Firebase Auth CUSTOM TOKEN carrying the merchant's id as a
// claim. Once the portal exchanges it via signInWithCustomToken(), request.auth
// is populated for the first time, which is what finally lets the rules scope
// merchant reads to the merchant's own documents.
//
// Migration is built in: a merchant still holding a plaintext password is
// verified against it once, then upgraded to a hash and the plaintext deleted.
// Nobody is locked out, and the collection drains itself of plaintext as people
// sign in. See migrateMerchantPasswords() in scripts/ to finish the stragglers.
// =============================================================================
exports.merchantSignIn = onRequest({ cors: true, invoker: "public", memory: "512MiB" /* password hashing needs more than the 256 MiB default */ }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");

  const identifier = String((req.body && req.body.identifier) || "").trim();
  const password = String((req.body && req.body.password) || "");
  if (!identifier || !password) {
    return badRequest(res, 422, "identifier and password are both required.");
  }

  // One message for "no such account" and "wrong password" alike — telling
  // them apart lets anyone enumerate which merchants exist.
  const DENY = "No account matches that User ID/email and password.";

  try {
    const byEmail = await db.collection("merchants").where("email", "==", identifier.toLowerCase()).limit(1).get();
    const snap = byEmail.empty
      ? await db.collection("merchants").where("userId", "==", identifier).limit(1).get()
      : byEmail;
    const doc = snap.empty ? null : snap.docs[0];

    // Count the attempt before checking the password (see signInThrottle.js).
    // Keyed by account, so switching between email and User ID doesn't earn
    // extra guesses. Unknown accounts are counted too: if only real ones were
    // ever throttled, being throttled would reveal which accounts exist. The
    // key is hashed so the collection never stores what people typed.
    const throttleKey = crypto
      .createHash("sha256")
      .update(doc ? `id:${doc.id}` : `unknown:${identifier.toLowerCase()}`)
      .digest("hex");
    const throttleRef = db.collection("signInAttempts").doc(throttleKey);
    const attempt = await db.runTransaction(async (tx) => {
      const plan = planSignInAttempt((await tx.get(throttleRef)).data(), Date.now());
      if (plan.allowed) tx.set(throttleRef, plan.next);
      return plan;
    });
    if (!attempt.allowed) {
      res.set("Retry-After", String(Math.ceil(attempt.retryAfterMs / 1000)));
      return badRequest(res, 429, signInWaitMessage(attempt.retryAfterMs));
    }

    if (!doc) {
      // Spend the same effort as a real check, so response time doesn't
      // reveal which accounts exist either.
      await hashMerchantPassword(password);
      return badRequest(res, 401, DENY);
    }

    const data = doc.data();
    const stored = data.passwordHash || data.password;
    const { ok, needsUpgrade } = await verifyMerchantPassword(password, stored);
    if (!ok) return badRequest(res, 401, DENY);

    // Right password: forget the failed attempts. Never blocks the sign-in.
    await throttleRef.delete().catch((e) => console.error("Could not clear sign-in attempts", e));

    // Mint the token BEFORE touching the stored password. Order matters: the
    // upgrade deletes the plaintext the old browser-side sign-in still relies
    // on, so running it first and then failing here would strand the merchant
    // with no way in by either route. Caught in testing, on exactly this path.
    let token;
    try {
      token = await admin.auth().createCustomToken(doc.id, { merchantId: doc.id, merchant: true });
    } catch (e) {
      // Minting needs the runtime service account to hold
      // roles/iam.serviceAccountTokenCreator. Say so plainly instead of
      // returning an opaque 500 that looks like a bad password.
      console.error("createCustomToken failed — grant the functions service account roles/iam.serviceAccountTokenCreator", e);
      return badRequest(res, 500, "Sign-in is temporarily unavailable. The token signer is not configured.");
    }

    if (needsUpgrade) {
      // Only now that the merchant definitely has a working token. A failure
      // here still leaves them signed in, so it is logged, not thrown.
      try {
        await doc.ref.update({
          passwordHash: await hashMerchantPassword(password),
          password: admin.firestore.FieldValue.delete(),
          passwordUpgradedAtMs: Date.now(),
        });
        console.log(`Migrated merchant ${doc.id} to a hashed password.`);
      } catch (e) {
        console.error(`Password upgrade failed for merchant ${doc.id}`, e);
      }
    }

    // Everything the portal used to read straight out of Firestore, minus the
    // password in either form. apiKey IS included: the portal calls campaign
    // endpoints with it (merchant-portal/index.html, "Bearer " + merchant
    // .apiKey), so withholding it would simply break those. That is not a
    // regression — today ANY stranger can read all four apiKeys out of the
    // open collection; after this only the merchant who proved their password
    // receives their own. Moving those calls onto the Firebase ID token, and
    // dropping apiKey from this response, is the follow-up.
    const { password: _pw, passwordHash: _ph, ...safe } = data;
    return res.status(200).json({ success: true, token, merchant: { id: doc.id, ...safe } });
  } catch (e) {
    console.error("merchantSignIn failed", e);
    return badRequest(res, 500, "Could not sign in — try again.");
  }
});

// =============================================================================
// Merchant sign-up, server-side — the other half of closing the merchants
// collection.
//
// merchantSignIn stopped the BROWSER from reading passwords. This stops it
// writing them: merchant-portal's signup used addDoc() straight into
// `merchants` with a plaintext `password` field, so every new registration
// would have put plaintext back into a collection we just finished cleaning,
// and the collection would have had to stay client-writable to allow it.
//
// Hashing happens here, the document is written with the Admin SDK, and
// nothing about registration needs client write access any more — which is
// what finally lets the rules drop `allow create: if true`.
//
// Deliberately NO fallback to the old client-side path, unlike sign-in. A
// failed sign-in locks out a working merchant and is worth a fallback; a
// failed registration is a retry. Falling back here would silently reintroduce
// the plaintext write this function exists to remove.
// =============================================================================
exports.merchantSignUp = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const b = req.body || {};

  const str = (v) => String(v == null ? "" : v).trim();
  const firstName = str(b.firstName), lastName = str(b.lastName), businessName = str(b.businessName);
  const street = str(b.street), city = str(b.city), province = str(b.province), postal = str(b.postal);
  const gstin = str(b.gstin), country = signupCountry(b.country), anniversary = str(b.anniversary);
  if (!country) return badRequest(res, 422, "country must be India or Canada.");
  const category = str(b.category);
  const email = str(b.email).toLowerCase();
  const password = String(b.password == null ? "" : b.password);
  // campaign-restaurant and campaign-groceries register with only a business
  // name, email and password — they have no address or User ID fields. Falling
  // back to the email keeps their accounts resolvable by the same sign-in
  // lookup, which searches email OR userId.
  const userId = str(b.userId) || email;

  // Only the three fields every caller actually collects are required here.
  // merchant-portal still validates its full form client-side before calling.
  const missing = Object.entries({ businessName, email }).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length || !password) return badRequest(res, 422, "Please fill in every field.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return badRequest(res, 422, "That email address doesn't look right.");
  const weak = merchantPasswordProblem(password, { email, userId });
  if (weak) return badRequest(res, 422, weak);

  try {
    // The old client-side signup only checked email. Sign-in resolves by email
    // OR userId, so a duplicate userId made sign-in ambiguous — whichever
    // document the query happened to return first would win. Both are checked.
    const [byEmail, byUserId] = await Promise.all([
      db.collection("merchants").where("email", "==", email).limit(1).get(),
      db.collection("merchants").where("userId", "==", userId).limit(1).get(),
    ]);
    if (!byEmail.empty) return badRequest(res, 409, "An account with this email already exists — sign in instead.");
    if (!byUserId.empty) return badRequest(res, 409, "That User ID is already taken — please choose another.");

    // `address` keeps a single composed line for anything that still reads it
    // as one string (invoice "merchantAddress" display, receipt headers).
    const address = [street, city, province, postal].filter(Boolean).join(", ");
    const ref = await db.collection("merchants").add({
      firstName, lastName, businessName,
      street, city, province, postal, address, gstin,
      country, anniversary, category, email, userId,
      passwordHash: await hashMerchantPassword(password),
      apiKey: `bavy_live_${crypto.randomBytes(24).toString("hex")}`,
      createdAtMs: Date.now(),
    });

    console.log(`Registered merchant ${ref.id} (${businessName}).`);
    return res.status(201).json({ success: true, merchantId: ref.id });
  } catch (e) {
    console.error("merchantSignUp failed", e);
    return badRequest(res, 500, "Couldn't register — try again.");
  }
});

// =============================================================================
// Loyalty redemption — the spend half of the balance receiveInvoice accrues.
//
// Until now loyaltyPoints was accrual only; the header comment at the top of
// this file said as much. A POS calls this BEFORE taking payment, gets a
// discount back, and shows the customer a revised total.
//
// POST { avyayaId, billCents, points? }   Authorization: Bearer <merchant apiKey>
//
// The arithmetic and the rules live in loyaltyRedemption.js so they can be
// tested without a network. What has to happen HERE is the part no pure
// function can do: re-read the balance inside a transaction. planRedemption()
// works from a balance read a moment ago, and two tills at the same shop can
// scan the same customer at the same instant. The transaction is the only
// thing standing between that and a negative balance.
//
// Idempotency: a POS that retries on a dropped response must not spend twice.
// Pass `idempotencyKey` and a repeat returns the original result rather than
// redeeming again.
// =============================================================================
exports.redeemPoints = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;

  const body = req.body || {};
  const scannedId = normalizeAvyayaId(body.avyayaId);
  if (!scannedId) return badRequest(res, 422, "avyayaId is required and must look like AVY-XXXX-XXXX.");
  const avyayaId = (await resolveAlias(scannedId)).avyayaId;

  const billCents = Number(body.billCents);
  if (!Number.isFinite(billCents) || billCents <= 0) {
    return badRequest(res, 422, "billCents is required and must be a positive whole number of cents.");
  }
  const requestedPoints = Number(body.points) || 0;
  const idemKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
    ? body.idempotencyKey.trim().slice(0, 120) : null;

  const merchantName = merchantDoc.businessName || "";
  const balanceRef = db.collection("loyaltyPoints").doc(loyaltyDocId(avyayaId, merchantName));

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(balanceRef);
      const data = snap.exists ? snap.data() : null;
      const balance = data ? Number(data.points) || 0 : 0;

      // A retried request returns what it returned the first time.
      if (idemKey && data && data.lastRedemptionKey === idemKey) {
        return { replay: true, ...(data.lastRedemption || {}) };
      }

      const plan = planRedemption({
        balancePoints: balance,
        requestedPoints,
        billCents: Math.trunc(billCents),
        // A merchant may tighten the share of a bill points can cover.
        maxBillFraction: typeof merchantDoc.loyaltyMaxBillFraction === "number"
          ? merchantDoc.loyaltyMaxBillFraction : undefined,
        centsPerPoint: typeof merchantDoc.loyaltyCentsPerPoint === "number"
          ? merchantDoc.loyaltyCentsPerPoint : undefined,
      });
      if (!plan.ok) return { refused: true, ...plan };

      // Re-check against the balance this transaction actually read. The plan
      // was computed from the same read, but a merchant-level rate change or a
      // concurrent write can still land here first.
      if (plan.points > balance) {
        return { refused: true, reason: "insufficient", points: 0, discountCents: 0 };
      }

      const entryRef = balanceRef.collection("entries").doc();
      const record = {
        points: plan.points,
        discountCents: plan.discountCents,
        payableCents: plan.payableCents,
        remainingPoints: plan.remainingPoints,
        entryId: entryRef.id,
      };

      tx.set(balanceRef, {
        avyayaId,
        merchant: merchantName,
        points: plan.remainingPoints,
        updatedAtMs: Date.now(),
        ...(idemKey ? { lastRedemptionKey: idemKey, lastRedemption: record } : {}),
      }, { merge: true });

      // Negative points: the ledger reads as accrual and spend in one place.
      tx.create(entryRef, {
        points: -plan.points,
        kind: "redemption",
        discountCents: plan.discountCents,
        billCents: Math.trunc(billCents),
        createdAtMs: Date.now(),
      });

      return record;
    });

    if (result.refused) {
      return res.status(200).json({
        success: true, redeemed: false,
        reason: result.reason,
        message: explainRedemption(result.reason, result),
        points: 0, discountCents: 0,
        payableCents: Math.trunc(billCents),
      });
    }
    return res.status(200).json({
      success: true, redeemed: true, replay: !!result.replay,
      points: result.points,
      discountCents: result.discountCents,
      payableCents: result.payableCents,
      remainingPoints: result.remainingPoints,
      entryId: result.entryId || null,
    });
  } catch (e) {
    console.error("redeemPoints failed", e);
    return badRequest(res, 500, "Could not redeem points — try again.");
  }
});

// =============================================================================
// Pending charges — the handshake between a till and a customer's phone.
//
//   createPendingCharge   merchant apiKey   POS scans, writes the charge
//   resolvePendingCharge  customer ID token customer answers (dismiss / pay)
//   pendingChargeStatus   merchant apiKey   POS reads the answer before closing
//
// The customer's app does NOT write. It subscribes to its own charge document
// (rules below scope reads to the owner) and calls resolvePendingCharge to
// answer. Keeping the state machine server-side is what makes "exactly one
// transition wins" true no matter how many clients are shouting.
//
// There is deliberately no payment here yet. Proving that a till and a phone
// agree on one outcome is the hard part and needs no Stripe, no App Store and
// no merchant onboarding; the wallet sheet is a later layer on top.
// =============================================================================

exports.createPendingCharge = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;

  const body = req.body || {};
  const scanned = normalizeAvyayaId(body.avyayaId);
  if (!scanned) return badRequest(res, 422, "avyayaId is required and must look like AVY-XXXX-XXXX.");
  const avyayaId = (await resolveAlias(scanned)).avyayaId;

  const built = newPendingCharge({
    avyayaId,
    merchant: merchantDoc.businessName || "",
    merchantId: merchantDoc.id || null,
    billCents: body.billCents,
    lines: body.lines,
    ttlMs: body.ttlSeconds ? Number(body.ttlSeconds) * 1000 : undefined,
    now: Date.now(),
  });
  if (!built.ok) return badRequest(res, 422, "A positive billCents and a known customer are required.");

  try {
    // One live charge per customer per merchant. A cashier who scans twice
    // should replace the prompt on the phone, not stack two of them.
    const open = await db.collection("pendingCharges")
      .where("avyayaId", "==", avyayaId)
      .where("merchant", "==", built.charge.merchant)
      .where("state", "==", "pending")
      .get();
    const batch = db.batch();
    open.docs.forEach((d) => batch.update(d.ref, { state: "expired", supersededAtMs: Date.now() }));
    const ref = db.collection("pendingCharges").doc();
    batch.create(ref, built.charge);
    await batch.commit();

    return res.status(201).json({
      success: true,
      chargeId: ref.id,
      state: built.charge.state,
      expiresAtMs: built.charge.expiresAtMs,
      superseded: open.size,
    });
  } catch (e) {
    console.error("createPendingCharge failed", e);
    return badRequest(res, 500, "Could not open the charge.");
  }
});

exports.resolvePendingCharge = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  if (req.method !== "POST") return badRequest(res, 405, "Only POST is supported.");
  const m = (req.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return badRequest(res, 401, "Missing Firebase ID token.");
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1].trim());
  } catch {
    return badRequest(res, 401, "That sign-in token isn't valid.");
  }

  const chargeId = String((req.body && req.body.chargeId) || "").trim();
  const event = String((req.body && req.body.event) || "").trim();
  if (!chargeId || ["pay", "dismiss"].indexOf(event) === -1) {
    return badRequest(res, 422, "chargeId and event ('pay' or 'dismiss') are required.");
  }

  // The caller must own the charge. Resolve their avyayaId from their profile
  // rather than trusting anything in the body.
  const email = String(decoded.email || "").trim().toLowerCase();
  const prof = await db.collection("profiles").doc(email).get();
  const myId = prof.exists ? prof.data().avyayaId : null;
  if (!myId) return badRequest(res, 403, "No Avyaya profile is linked to this sign-in.");

  const ref = db.collection("pendingCharges").doc(chargeId);
  try {
    const out = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return { ok: false, reason: "no_such_charge" };
      const charge = snap.data();
      if (charge.avyayaId !== myId) return { ok: false, reason: "not_yours" };

      const decision = applyChargeEvent(charge, event, Date.now());
      if (!decision.ok) return decision;
      if (decision.changed) {
        tx.update(ref, { state: decision.state, resolvedAtMs: Date.now(), resolvedBy: "customer" });
      }
      return decision;
    });

    if (!out.ok) {
      const code = out.reason === "not_yours" ? 403 : 404;
      return badRequest(res, code, out.reason === "not_yours"
        ? "That charge belongs to a different account." : "No such charge.");
    }
    return res.status(200).json({
      success: true, state: out.state, changed: out.changed,
      alreadyResolved: !!out.alreadyResolved, conflict: !!out.conflict,
    });
  } catch (e) {
    console.error("resolvePendingCharge failed", e);
    return badRequest(res, 500, "Could not record your choice.");
  }
});

exports.pendingChargeStatus = onRequest({ cors: true, invoker: "public" }, async (req, res) => {
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  const chargeId = String(req.query.chargeId || (req.body && req.body.chargeId) || "").trim();
  if (!chargeId) return badRequest(res, 422, "chargeId is required.");

  try {
    const ref = db.collection("pendingCharges").doc(chargeId);
    const snap = await ref.get();
    if (!snap.exists) return badRequest(res, 404, "No such charge.");
    const charge = snap.data();
    if ((charge.merchant || "") !== (merchantDoc.businessName || "")) {
      return badRequest(res, 403, "That charge belongs to a different merchant.");
    }
    const state = effectiveChargeState(charge, Date.now());
    // Write the timeout down once, so the till and the phone cannot disagree
    // about a charge that aged out while nobody was looking.
    if (state === "expired" && charge.state === "pending") {
      await ref.update({ state: "expired", resolvedAtMs: Date.now(), resolvedBy: "timeout" });
    }
    return res.status(200).json({
      success: true, chargeId, state,
      settled: state !== "pending",
      instruction: tillInstruction(state),
      billCents: charge.billCents,
      expiresAtMs: charge.expiresAtMs,
    });
  } catch (e) {
    console.error("pendingChargeStatus failed", e);
    return badRequest(res, 500, "Could not read the charge.");
  }
});

// =============================================================================
// GET or POST /downloadCampaignReport: the GiN Campaign Offers Report, the
// merchant's own record of every offer their campaigns sent (see
// campaignReport.js). Optional `from` / `to` (YYYY-MM-DD, the shop's own days)
// limit it to offers sent in that period. Answers a CSV that opens in Excel.
// =============================================================================
const campaignReport = require("./campaignReport");
const REPORT_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

exports.downloadCampaignReport = onRequest({ cors: true, invoker: "public", timeoutSeconds: 120, memory: "512MiB" }, async (req, res) => {
  if (!["GET", "POST"].includes(req.method)) return badRequest(res, 405, "Only GET and POST are supported.");
  const merchantDoc = await authenticateMerchant(req, res);
  if (!merchantDoc) return;
  const ask = { ...(req.query || {}), ...(req.body || {}) };
  const from = String(ask.from || ""), to = String(ask.to || "");
  if ((from && !REPORT_DAY_RE.test(from)) || (to && !REPORT_DAY_RE.test(to))) return badRequest(res, 422, "Dates must look like 2026-12-30.");
  if (ask.format && !["csv", "xlsx"].includes(String(ask.format).toLowerCase())) return badRequest(res, 422, "Format must be csv or xlsx.");
  try {
    const timeZone = merchantTimeZone(merchantDoc), clock = zoneClock(timeZone);
    const fromMs = from ? clock.startOfDay(from) : null, toMs = to ? clock.endOfDay(to) : null;
    if (fromMs && toMs && fromMs > toMs) return badRequest(res, 422, "The start date is after the end date.");
    const orders = (await db.collection("campaigns").where("merchantEmail", "==", merchantDoc.email).get()).docs.map((d) => d.data());
    const codes = [...new Set(orders.flatMap((o) => (o.lines || []).map((l) => l.code)).filter(Boolean))];
    const offers = [];
    for (let i = 0; i < codes.length; i += 30) {
      const snap = await db.collection("offers").where("code", "in", codes.slice(i, i + 30)).get();
      snap.docs.forEach((d) => offers.push({ id: d.id, ...d.data() }));
    }
    const invoices = !offers.length ? [] : (await db.collection("invoices").where("merchant", "==", merchantDoc.businessName)
      .select("avyayaId", "merchant", "country", "invoiceNo", "createdAtMs", "items").get()).docs
      .map((d) => d.data()).filter((i) => !i.country || !merchantDoc.country || i.country === merchantDoc.country);
    const merchant = { email: merchantDoc.email, businessName: merchantDoc.businessName, category: merchantDoc.category, country: merchantDoc.country };
    const rows = campaignReport.buildCampaignReport({ merchant, orders, offers, invoices, timeZone, from: fromMs, to: toMs });
    const periodText = from || to ? `${from || "start"} to ${to || "today"}` : "All campaigns";
    const summary = campaignReport.buildCampaignSummary({ merchant, orders, offers, timeZone, from: fromMs, to: toMs });
    const xlsx = String(ask.format || "csv").toLowerCase() === "xlsx";
    const body = xlsx ? campaignReport.reportXlsx(rows, { merchant, timeZone, periodText, summary }) : campaignReport.reportCsv(rows, { merchant, timeZone, periodText, summary });
    const name = `GiN-Campaign-Offers-Report-${String(merchantDoc.businessName).replace(/[^A-Za-z0-9]+/g, "-")}-${new Date().toLocaleDateString("en-CA", { timeZone })}.${xlsx ? "xlsx" : "csv"}`;
    res.set("Content-Type", xlsx ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="${name}"`);
    res.set("Access-Control-Expose-Headers", "Content-Disposition"); // so the page can name the file
    res.set("Cache-Control", "no-store");
    return res.status(200).send(body);
  } catch (e) {
    console.error("downloadCampaignReport failed", e);
    return badRequest(res, 500, "Couldn't prepare your report. Please try again.");
  }
});
