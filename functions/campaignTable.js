// The "Campaign table": one flat, readable row per campaign, however it was
// paid for, plus one row per subscription bought. It is a copy for reading and
// reporting. The orders themselves stay in `campaigns` and `subscriptions`,
// and index.js fills this table from them whenever they change.
// Rows never say which shoppers matched, only how many offers were sent.
const { campaignSummary, orderLines } = require("./campaignSummary");
const { DAYS } = require("./subscription");

const TABLE = "Campaign table";
const STATUS = { sending: "Sending", sent: "Sent", failed: "Failed, will be retried", scheduled: "Scheduled", cancelled: "Cancelled, subscription refunded", merchantCancelled: "Cancelled by the merchant", submitted: "Received, set up by hand", paid: "Paid, no record of offers sent" };
const ALREADY_EXISTS = 6;

const date = (ms) => (ms ? new Date(ms) : null);
const parameters = (criteria) => (criteria || []).map((c) => {
  if (typeof c === "string") return c;
  const label = c.label || c.code || "", value = c.value === undefined || c.value === null ? "" : String(c.value);
  return value ? `${label}: ${value}` : label;
}).filter(Boolean).join("; ");

/** What every row of an order shares. */
function orderColumns(orderId, o) {
  return {
    type: "Campaign",
    method: o.viaSubscription ? "Subscription" : "Pay per use",
    orderId, reference: o.submissionReference || null,
    merchantEmail: o.merchantEmail || null, businessName: o.businessName || null, category: o.category || null,
    country: o.country || null, city: o.city || null,
    currency: o.country === "Canada" ? "CAD" : "INR",
    termsVersion: o.terms ? o.terms.version : null,
    createdAt: date(o.createdAtMs), sentAt: date(o.sentAtMs),
  };
}

/** Rows for a `campaigns` record: [{ id, row }]. `key` is the checkout's ID, so an order keeps its rows once it is paid. */
function campaignRows(orderId, order) {
  const key = order.pendingId || orderId, shared = orderColumns(orderId, order), summary = campaignSummary(order);
  const status = STATUS[order.status] || order.status || null;
  const total = (order.amountPaidSmallestUnit || 0) / 100;
  // Older orders kept no campaign details, only the results or just the package's name.
  const old = order.results && Array.isArray(order.results.lines) && order.results.lines.length ? order.results.lines : [{ name: order.tier || order.tierLabel || "Campaign", criteria: order.criteria }];
  const lines = summary ? summary.lines : old;
  return lines.map((l, i) => ({
    id: `${key}-${i + 1}`,
    row: {
      // An order's campaigns can start on different days, so one may be sent while another waits.
      ...shared, status: l.cancelled ? (l.cancelledBy ? STATUS.merchantCancelled : STATUS.cancelled) : l.sent != null ? STATUS.sent : status, orderTotal: total,
      campaignNumber: i + 1, campaignsInOrder: lines.length,
      campaign: l.name || "Campaign", parameters: parameters(l.criteria) || null, message: l.message || null, code: l.code || null,
      discountPct: l.discountPct ?? null, maxOff: l.capAmount ?? null, minimumBill: l.minBill ?? null,
      weeks: l.endsWithSubscription ? null : l.weeks ?? null, startsOn: l.startsOn || null, runsUntil: l.validUntil || null,
      // Null when the order had one price for several campaigns.
      price: order.viaSubscription ? 0 : l.price ?? (lines.length === 1 ? total : null),
      offersSent: l.sent ?? null,
      subscriptionId: l.subscriptionId || null,
    },
  }));
}

/** Rows for a checkout that isn't paid yet, or a subscriber's launch that is just starting. */
function checkoutRows(id, { campaign, plan, createdAtMs, amountSmallestUnit }) {
  const rows = campaignRows(id, {
    ...campaign, createdAtMs, stripeSessionId: id, amountPaidSmallestUnit: amountSmallestUnit || 0,
    results: null, sentAtMs: null, lines: plan ? orderLines(plan) : null,
  });
  return rows.map(({ id: rowId, row }) => ({ id: rowId, row: { ...row, status: campaign.viaSubscription ? "Sending" : "Waiting for payment" } }));
}

/** The row for a subscription payment. */
function subscriptionRow(id, p) {
  return {
    id,
    row: {
      ...orderColumns(id, p), type: "Subscription", method: "Subscription", subscriptionId: id,
      status: !p.refundedSmallestUnit ? "Paid" : p.refundedSmallestUnit >= p.amountPaidSmallestUnit ? "Refunded" : "Partly refunded",
      reference: "SUB-" + p.stripeSessionId.slice(-10).toUpperCase(),
      campaign: `Unlimited campaigns, ${p.periods * DAYS} days`,
      chosenWhenBought: (p.chosen || []).map((c) => c.name).join("; ") || null,
      startsAt: date(p.startsAtMs), endsAt: date(p.endsAtMs), runsUntil: p.endsOn || null,
      price: p.amountPaidSmallestUnit / 100, orderTotal: p.amountPaidSmallestUnit / 100, refunded: (p.refundedSmallestUnit || 0) / 100,
    },
  };
}

/** Everything that writes the table. All of it is safe to repeat, and in any order. */
module.exports = (db) => {
  const rowRef = (id) => db.collection(TABLE).doc(id);

  /** Only adds rows: if the order was already paid by the time this runs, its newer rows stay. */
  async function saveCheckout(id, checkout) {
    await Promise.all(checkoutRows(id, checkout).map((r) => rowRef(r.id).create(r.row).catch((e) => { if (e.code !== ALREADY_EXISTS) throw e; })));
  }

  /** Reads the order again in a transaction, so a late update can't put back an older status. */
  async function saveCampaign(id) {
    await db.runTransaction(async (tx) => {
      const order = (await tx.get(db.collection("campaigns").doc(id))).data();
      if (order) for (const r of campaignRows(id, order)) tx.set(rowRef(r.id), r.row);
    });
  }

  async function saveSubscription(id, payment) {
    const r = subscriptionRow(id, payment);
    await rowRef(r.id).set(r.row);
  }

  /** Adds everything ordered before the table existed. Returns how many orders it went through. */
  async function fillFromOrders() {
    const [orders, payments, checkouts] = await Promise.all(["campaigns", "subscriptions", "pendingCampaignCheckouts"].map((c) => db.collection(c).get()));
    for (const d of orders.docs) await saveCampaign(d.id);
    for (const d of payments.docs) await saveSubscription(d.id, d.data());
    for (const d of checkouts.docs) await saveCheckout(d.id, d.data());
    return { campaigns: orders.docs.length, subscriptions: payments.docs.length, checkouts: checkouts.docs.length };
  }

  return { saveCheckout, saveCampaign, saveSubscription, fillFromOrders };
};
module.exports.TABLE = TABLE;
module.exports.STATUS = STATUS;
module.exports.campaignRows = campaignRows;
