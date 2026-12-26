// A merchant's own campaigns and payments, for the main page and the history
// screen. Read from the orders themselves, so a campaign shows up the moment
// it is launched. Built from the same rows as the Campaign table.
const { campaignRows } = require("./campaignTable");
const { DAYS, paidPeriod } = require("./subscription");
const { STATUS } = require("./campaignTable");

/** What a campaign is doing today. `today` is the shop's own date, YYYY-MM-DD. */
function stateOf(row, status, today) {
  if (row.status === STATUS.cancelled || row.status === STATUS.merchantCancelled) return "Cancelled";
  const sent = status === "sent" || row.offersSent !== null;
  if (!sent && row.startsOn && row.startsOn > today) return "Scheduled";
  if (status === "scheduled" && !sent) return "Sending"; // its day has come; the next hourly run sends it
  if (!sent && (status === "sending" || status === "failed")) return "Sending"; // a failed send is tried again
  if (!sent) return "Received"; // paid for on the older pages, with no record of offers going out
  if (!row.runsUntil) return "Sent"; // older orders didn't keep their end date
  return row.runsUntil >= today ? "Active" : "Ended";
}

/** `orders` and `payments` are [{ id, data }] from `campaigns` and `subscriptions`. Newest first. */
function merchantHistory(orders, payments, today, merchant, now) {
  const newest = (a, b) => b.at - a.at;
  const reference = (id, o) => o.submissionReference || String(id).slice(-12).toUpperCase();
  const campaigns = orders.flatMap(({ id, data }) => campaignRows(id, data).map(({ row }, line) => ({ row, line, state: stateOf(row, data.status, today) })).map(({ row, line, state }) => ({
    orderId: id, reference: reference(id, data), at: data.createdAtMs || 0, state,
    ...(state === "Scheduled" && data.viaSubscription && { line }), // cancelCampaign takes it
    ...(state === "Cancelled" && row.status === STATUS.merchantCancelled && { cancelledBy: "merchant" }),
    method: row.method, name: row.campaign, parameters: row.parameters, message: row.message, code: row.code,
    discountPct: row.discountPct, maxOff: row.maxOff, minimumBill: row.minimumBill, startsOn: row.startsOn, runsUntil: row.runsUntil,
    price: row.price, sent: row.offersSent, summary: Array.isArray(data.lines),
  })));
  const paid = [
    ...orders.filter(({ data }) => !data.viaSubscription && data.amountPaidSmallestUnit > 0).map(({ id, data }) => {
      const names = campaignRows(id, data).map(({ row }) => row.campaign);
      return { orderId: id, reference: reference(id, data), at: data.createdAtMs || 0, type: "Pay per use", amount: data.amountPaidSmallestUnit / 100, names, summary: Array.isArray(data.lines) };
    }),
    ...payments.map(({ id, data }) => ({
      orderId: id, reference: "SUB-" + String(data.stripeSessionId || id).slice(-10).toUpperCase(), at: data.createdAtMs || 0, type: "Subscription",
      amount: data.amountPaidSmallestUnit / 100, names: [`${data.periods * DAYS} days of unlimited campaigns`], ...paidPeriod(data, merchant, now), summary: true,
    })),
  ];
  return { campaigns: campaigns.sort(newest), payments: paid.sort(newest) };
}

module.exports = { merchantHistory };
