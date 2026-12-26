// What a merchant bought and how it went, built from the paid order itself
// (campaigns/{id}), so the page and the downloaded PDF always say the same.
const PDFDocument = require("pdfkit");
const { registerBrandFonts } = require("./pdfFonts");
const { pricedCount, merchantTimeZone } = require("./campaignAudience");
const { DAYS } = require("./subscription");

const MAROON = "#4A1620", BURNT = "#A8440A", CREAM = "#F7F4EF", LINE = "#DCD5C4", MUTED = "#6B5358";

/** The parts of a plan worth keeping on the order. Says nothing about shoppers. */
function orderLines(plan) {
  const total = pricedCount(plan);
  return plan.lines.map((l) => ({
    name: l.name || "Your campaign", message: l.tier.offerText, code: l.code, ...(l.startsOn && { startsOn: l.startsOn }), validUntil: l.validUntil,
    discountPct: l.criteria[0].discountPct, capAmount: l.criteria[0].capAmount, minBill: l.tier.minBill || 0,
    // A cart is priced campaign by campaign. Other plans have one price for everything.
    ...(plan.mode === "cart" && { weeks: l.weeks, share: (l.criteria.length * l.weeks) / total }),
    ...(l.endsWithSubscription && { endsWithSubscription: true }),
    // The subscription payment (subscriptions/{id}) whose days cover this campaign's start.
    ...(l.subscriptionId && { subscriptionId: l.subscriptionId }),
    criteria: l.criteria.map((c) => ({ code: c.code, label: c.short || c.label, value: c.value })),
  }));
}

/** `order` is a campaigns record. Null for orders that hold no campaign details. */
function campaignSummary(order) {
  if (!order || !Array.isArray(order.lines)) return null;
  const amount = order.amountPaidSmallestUnit / 100, results = order.results;
  return {
    reference: order.submissionReference || order.stripeSessionId.slice(-12).toUpperCase(),
    businessName: order.businessName, paidAtMs: order.createdAtMs, status: order.status,
    amount, currency: order.country === "Canada" ? "CAD" : "INR", symbol: order.country === "Canada" ? "$" : "₹",
    termsVersion: order.terms ? order.terms.version : null,
    viaSubscription: !!order.viaSubscription,
    totalCustomers: results ? results.totalCustomers : null,
    lines: order.lines.map(({ share, ...l }, i) => ({
      ...l,
      price: share === undefined || order.viaSubscription ? null : Math.round(amount * share * 100) / 100,
      sent: results ? results.lines[i].sent : null,
      unsupported: results ? results.lines[i].unsupported : [],
      ...(results && results.lines[i].cancelled && { cancelled: true, ...(results.lines[i].cancelledBy && { cancelledBy: results.lines[i].cancelledBy }) }),
    })),
  };
}

/**
 * The same shape for a subscription payment `p`: every campaign launched with
 * it (`orders`, campaigns records), then any still waiting that were in the
 * cart when it was bought.
 */
function subscriptionSummary(p, orders = []) {
  const launched = orders.flatMap((o) => campaignSummary(o).lines
    .filter((l) => !l.subscriptionId || l.subscriptionId === p.stripeSessionId) // one order can span two payments
    .map((l) => ({ ...l, launchedAtMs: o.createdAtMs })));
  const waiting = (p.chosen || []).filter((c) => !launched.some((l) => l.name === c.name));
  return {
    reference: "SUB-" + p.stripeSessionId.slice(-10).toUpperCase(), businessName: p.businessName, paidAtMs: p.createdAtMs, status: "sent",
    amount: p.amountPaidSmallestUnit / 100, currency: "CAD", symbol: "$", termsVersion: p.terms.version,
    lines: [...launched, ...waiting.map((l) => ({ ...l, price: null, sent: null, unsupported: [], waiting: true }))],
    refunded: (p.refundedSmallestUnit || 0) / 100,
    subscription: { days: p.periods * DAYS, startsAtMs: p.startsAtMs, endsAtMs: p.endsAtMs, endsOn: p.endsOn },
  };
}

function campaignSummaryPdf(s, merchant) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 0, info: { Title: `GiN order summary ${s.reference}`, Author: "Avyaya Solutions Corporation" } });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks))).on("error", reject);
    registerBrandFonts(doc);

    const L = 48, W = doc.page.width - 96, BOTTOM = doc.page.height - 56;
    const money = (n) => s.symbol + Number(n).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
    let y = 0;
    const write = (text, x, w, { size = 9.5, bold, color = MAROON, align } = {}) => {
      doc.font(bold ? "Body-Bold" : "Body").fontSize(size).fillColor(color).text(text, x, y, { width: w, align, lineGap: 1.5 });
      return doc.y - y;
    };
    const height = (text, w, size, bold) => doc.font(bold ? "Body-Bold" : "Body").fontSize(size).heightOfString(text, { width: w, lineGap: 1.5 });
    const room = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = 48; } };
    const rule = () => { doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.7).strokeColor(LINE).stroke(); };

    doc.rect(0, 0, doc.page.width, 92).fill(MAROON);
    y = 26; write("GiN", L, 200, { size: 22, bold: true, color: "#FFFFFF" });
    y = 56; write("Global Invoice Network", L, 250, { size: 9, color: "#F3E4E7" });
    y = 34; write("Order summary", L, W, { size: 14, bold: true, color: "#FFFFFF", align: "right" });
    y = 114;

    const day = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });
    const paid = s.viaSubscription ? "Included in your subscription" : `${money(s.amount)} ${s.currency}`;
    const facts = [
      ["Business", s.businessName],
      ["Reference", s.reference],
      [s.viaSubscription ? "Launched on" : "Paid on", new Date(s.paidAtMs).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short", timeZone: merchantTimeZone(merchant) })],
      ...(s.subscription ? [["Subscription", `${s.subscription.days} days of unlimited campaigns`], ["Runs until", day(s.subscription.endsOn)]] : []),
      ...(s.viaSubscription ? [] : [["Paid by", "Card, through Stripe"]]),
      ["Amount paid", paid],
      ...(s.refunded ? [["Refunded", `${money(s.refunded)} ${s.currency}`]] : []),
    ];
    for (const [k, v] of facts) {
      const last = k === "Amount paid";
      write(k, L, 110, { color: MUTED });
      y += write(String(v || ""), L + 120, W - 120, { bold: true, color: last ? BURNT : MAROON }) + 5;
    }
    y += 12;
    write(s.lines.length ? `Campaigns in this order (${s.lines.length})` : "Campaigns", L, W, { size: 12, bold: true });
    y += 22;
    if (!s.lines.length) y += write("You haven't launched any yet. Download this summary again later to see every campaign you launch with this subscription.", L, W) + 14;

    const shortDay = (at, timeZone) => new Date(at).toLocaleDateString("en-US", { dateStyle: "medium", timeZone });
    const cols = [[0, 0.56], [0.58, 0.42]];
    s.lines.forEach((l) => {
      const offer = `${l.discountPct}% off, up to ${money(l.capAmount)} a bill` + (l.minBill ? `, on bills over ${money(l.minBill)}` : "") +
        "." + (l.startsOn ? ` Runs ${shortDay(l.startsOn + "T12:00:00Z", "UTC")} to ${shortDay(l.validUntil + "T12:00:00Z", "UTC")}${l.endsWithSubscription ? ", when your subscription ends" : ""}.` : "") +
        (!l.startsOn && l.weeks && !l.endsWithSubscription ? ` Runs for ${l.weeks} ${l.weeks === 1 ? "week" : "weeks"}.` : "") +
        (!l.startsOn && l.validUntil ? ` Until ${shortDay(l.validUntil + "T12:00:00Z", "UTC")}${l.endsWithSubscription ? ", when your subscription ends" : ""}.` : "") +
        (l.message ? `\nMessage: ${l.message}` : "");
      const head = height(l.name, W - 110, 10.5, true) + height(offer, W - 24, 9) + 28;
      room(head + 60);
      const top = y;
      doc.rect(L, top, W, head).fill(CREAM);
      y = top + 9;
      if (l.price != null) write(money(l.price), L + 12, W - 24, { size: 10.5, bold: true, align: "right" });
      y += write(l.name, L + 12, W - 110, { size: 10.5, bold: true }) + 3;
      write(offer, L + 12, W - 24, { size: 9 });
      y = top + head + 8;
      write("Parameter", L + 12, 200, { size: 8, bold: true, color: MUTED });
      write("Your choice", L + W * cols[1][0], W * cols[1][1], { size: 8, bold: true, color: MUTED });
      y += 14;
      for (const c of l.criteria) {
        const h = Math.max(height(c.label, W * cols[0][1] - 12, 9), height(c.value, W * cols[1][1], 9));
        room(h + 10);
        rule(); y += 5;
        write(c.label, L + 12, W * cols[0][1] - 12, { size: 9 });
        write(c.value, L + W * cols[1][0], W * cols[1][1], { size: 9, bold: true });
        y += h + 5;
      }
      room(24);
      rule(); y += 6;
      const went = l.waiting ? "Not launched yet." : l.cancelled ? `${l.cancelledBy ? "You cancelled this before its start date." : "Cancelled before its start date, because the subscription was refunded."} No offers were sent.` : (l.launchedAtMs ? `Launched ${shortDay(l.launchedAtMs, merchantTimeZone(merchant))}. ` : "") + (l.sent == null ? "Offers are being sent." : `Sent to ${l.sent.toLocaleString("en-US")} ${l.sent === 1 ? "customer" : "customers"}.`) + ` Code ${l.code}`;
      y += write(went, L + 12, W - 24, { size: 9, color: MUTED }) + 18;
    });

    room(60);
    rule(); y += 10;
    write(s.viaSubscription ? "Total" : "Total paid", L + 12, 200, { size: 12, bold: true });
    y += write(paid, L, W - 12, { size: 12, bold: true, align: "right" }) + 16;
    write("This is a summary of your order, not a tax invoice." + (s.termsVersion ? ` You agreed to the GiN Campaign Terms dated ${s.termsVersion}.` : "") +
      " Avyaya Solutions Corporation, Whitby, Ontario, Canada. Questions: avyayasolutionscorporation@gmail.com", L, W, { size: 8, color: MUTED });
    doc.end();
  });
}

module.exports = { orderLines, campaignSummary, subscriptionSummary, campaignSummaryPdf };
