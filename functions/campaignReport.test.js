// GiN Campaign Offers Report: what a merchant can pull about the offers their campaigns sent.
const test = require("node:test");
const assert = require("node:assert/strict");
const { col, call } = require("./testing/fakeFirebase");
const fns = require("./index");
const R = require("./campaignReport");

const DAY = 86400000, now = Date.now();
const ago = (d) => now - d * DAY;
const bill = (id, avyayaId, merchant, daysAgo, items, more = {}) => ({ invoiceNo: id, avyayaId, merchant, country: "Canada", createdAtMs: ago(daysAgo), items, ...more });
const item = (name, category) => ({ name, category, qty: 1, unit: 5 });

test("the app code matches the customer app's formula", () => {
  assert.equal(R.appCode("287e43aea4587736"), "AVL-287E43");
  assert.equal(R.appCode("a-b_c1d2e3f4"), "AVL-ABC1D2");
});

test("shoppers get a reference, never their GiN ID, and it differs between merchants", () => {
  const a = R.shopperRef("AVY-EHFD-C527", "one@shop.ca"), b = R.shopperRef("AVY-EHFD-C527", "two@shop.ca");
  assert.match(a, /^S-[0-9A-F]{6}$/);
  assert.equal(a, R.shopperRef("AVY-EHFD-C527", "ONE@shop.ca"), "stable for one merchant");
  assert.notEqual(a, b);
  assert.ok(!a.includes("EHFD"));
});

test("categories are the tabs the merchant sees", () => {
  assert.equal(R.categoryFor("Groceries", "Turn a first visit into a habit"), "New shoppers");
  assert.equal(R.categoryFor("Groceries", "Reward frequent visitors"), "Loyalty");
  assert.equal(R.categoryFor("Food", "Reward frequent visitors"), "Retention");
  assert.equal(R.categoryFor("Food", "Something new"), "Custom");
});

const merchant = { email: "m@shop.ca", businessName: "Fresh Shop", category: "Groceries", country: "Canada" };
const line = (code, name, criteria) => ({ code, name, criteria, discountPct: 10, capAmount: 15, minBill: 0, validUntil: "2027-01-13" });
const order = { merchantEmail: "m@shop.ca", lines: [
  line("C-1", "Reward an aisle's regulars", [{ code: "CAT", label: "Aisle they buy", value: "Fresh Produce" }, { code: "FRQ", label: "Visits in 3 months", value: "2" }]),
  line("C-2", "Turn a first visit into a habit", [{ code: "SLO", label: "Visits so far", value: "2 visits in 8 weeks" }]),
  line("C-3", "Win over new people", [{ code: "NEV", label: "Never visited", value: "All time" }]),
] };
const invoices = [
  bill("NF-1", "AVY-A", "Fresh Shop", 100, [item("Bananas", "Fresh Produce")]), // older than 3 months: never shown
  bill("NF-2", "AVY-A", "Fresh Shop", 40, [item("Bananas", "Fresh Produce")]),
  bill("NF-3", "AVY-A", "Fresh Shop", 10, [item("Milk", "Dairy & Eggs")]),
  bill("OT-9", "AVY-A", "Other Shop", 5, [item("Apples", "Fresh Produce")]), // another merchant's bill: never shown
  bill("NF-4", "AVY-B", "Fresh Shop", 3, [item("Rice", "Staples")]),
];
const offers = [
  { id: "aaaaaa111", avyayaId: "AVY-A", merchant: "Fresh Shop", code: "C-1", createdAtMs: ago(1), expiresAtMs: now + 9 * DAY },
  { id: "bbbbbb222", avyayaId: "AVY-B", merchant: "Fresh Shop", code: "C-2", createdAtMs: ago(1), expiresAtMs: now + 9 * DAY, redeemedAtMs: ago(0) },
  { id: "cccccc333", avyayaId: "AVY-C", merchant: "Fresh Shop", code: "C-3", createdAtMs: ago(1), expiresAtMs: ago(0.5) },
  { id: "dddddd444", avyayaId: "AVY-A", merchant: "Someone Else", code: "C-1", createdAtMs: ago(1) }, // not theirs
];

test("each offer lists the merchant's own invoices from the 3 months before it was sent", () => {
  const rows = R.buildCampaignReport({ merchant, orders: [order], offers, invoices, now });
  assert.equal(rows.length, 3);
  const a = rows.find((r) => r.campaignCode === "C-1");
  assert.equal(a.invoices, "NF-2, NF-3", "aisle bill NF-2 plus both visits; not NF-1 (too old), not OT-9 (other merchant)");
  assert.equal(a.category, "Loyalty");
  assert.equal(a.appCode, "AVL-AAAAAA");
  assert.equal(a.settings, "Aisle they buy: Fresh Produce; Visits in 3 months: 2");
  assert.equal(a.status, "Active");
  const b = rows.find((r) => r.campaignCode === "C-2");
  assert.equal(b.invoices, "NF-4");
  assert.match(b.status, /^Redeemed /);
  const c = rows.find((r) => r.campaignCode === "C-3");
  assert.equal(c.status, "Expired");
  assert.equal(c.invoiceCount, 0);
  assert.match(c.note, /across GiN/);
});

test("new-to-GiN campaigns list the shopper's own bills here since they became new", () => {
  const ord = { merchantEmail: "m@shop.ca", lines: [line("N-1", "Turn a first visit into a habit", [{ code: "NEW", label: "First GiN visit", value: "Last 30 days" }, { code: "REC", label: "Shopped in the last", value: "1 month" }])] };
  const bills = [bill("NB-1", "AVY-N", "Fresh Shop", 20, []), bill("NB-2", "AVY-N", "Fresh Shop", 4, []), bill("NB-0", "AVY-N", "Fresh Shop", 45, [])];
  const [row] = R.buildCampaignReport({ merchant, orders: [ord], offers: [{ id: "nnnnnn1", avyayaId: "AVY-N", merchant: "Fresh Shop", code: "N-1", createdAtMs: ago(1) }], invoices: bills, now });
  assert.equal(row.invoices, "NB-1, NB-2");
  assert.match(row.note, /across GiN/);
});

test("the CSV carries no GiN IDs and no other merchant's invoices", () => {
  const rows = R.buildCampaignReport({ merchant, orders: [order], offers, invoices, now });
  const csv = R.reportCsv(rows, { merchant });
  assert.ok(csv.startsWith("﻿" + R.REPORT_NAME));
  assert.ok(!/AVY-[ABC]\b/.test(csv), "no GiN IDs");
  assert.ok(!csv.includes("OT-9") && !csv.includes("NF-1"));
  for (const [, h] of R.COLUMNS) assert.ok(csv.includes(h.includes(",") ? `"${h}"` : h), h);
});

// ---- the endpoint ---------------------------------------------------------------
for (const [id, m] of Object.entries({ r1: { email: "r1@x.com", businessName: "Shop One", category: "Groceries", country: "Canada", city: "Toronto", apiKey: "key-r1" },
  r2: { email: "r2@x.com", businessName: "Shop Two", category: "Groceries", country: "Canada", city: "Toronto", apiKey: "key-r2" } })) col("merchants").set(id, m);
col("campaigns").set("cs_r1", { merchantEmail: "r1@x.com", status: "sent", createdAtMs: ago(2), lines: [line("R1-1", "Spend more, save more", [{ code: "REC", label: "Shopped in the last", value: "1 month" }])] });
col("campaigns").set("cs_r2", { merchantEmail: "r2@x.com", status: "sent", createdAtMs: ago(2), lines: [line("R2-1", "Spend more, save more", [{ code: "REC", label: "Shopped in the last", value: "1 month" }])] });
col("offers").set("off111111", { avyayaId: "AVY-ZZZZ-0001", merchant: "Shop One", code: "R1-1", createdAtMs: ago(1), expiresAtMs: now + DAY });
col("offers").set("off222222", { avyayaId: "AVY-ZZZZ-0002", merchant: "Shop Two", code: "R2-1", createdAtMs: ago(1), expiresAtMs: now + DAY });
col("invoices").set("i1", bill("S1-77", "AVY-ZZZZ-0001", "Shop One", 6, [item("Rice", "Staples")]));
col("invoices").set("i2", bill("S2-88", "AVY-ZZZZ-0002", "Shop Two", 6, [item("Rice", "Staples")]));
const pull = (apiKey, body) => call(fns.downloadCampaignReport, body || {}, { apiKey });

test("only a signed-in merchant, and only their own offers", async () => {
  assert.equal((await pull()).status, 401);
  const r = await pull("key-r1");
  assert.equal(r.status, 200);
  const csv = String(r.body);
  assert.ok(csv.includes("Shop One") && csv.includes("S1-77") && csv.includes("AVL-OFF111"));
  assert.ok(!csv.includes("S2-88") && !csv.includes("AVL-OFF222") && !csv.includes("Shop Two"));
  assert.ok(!csv.includes("AVY-ZZZZ"), "never a GiN ID");
});

test("dates filter by when the offer was sent, and bad dates are refused", async () => {
  assert.equal((await pull("key-r1", { from: "30-12-2026" })).status, 422);
  const future = new Date(now + 5 * DAY).toISOString().slice(0, 10);
  const r = await pull("key-r1", { from: future });
  assert.equal(r.status, 200);
  assert.ok(String(r.body).includes("Offers,0"));
});

test("summary: offers launched vs customers received vs customers availed", () => {
  const ord = { merchantEmail: "m@shop.ca", sentAtMs: ago(3), lines: [line("S-1", "Spend more, save more", [{ code: "REC", label: "Shopped in the last", value: "1 month" }]), line("S-2", "Reward frequent visitors", [{ code: "FRQ", label: "Visits", value: "3" }]), line("S-3", "Fill the missing aisle", [])],
    results: { lines: [{ sent: 4 }, { sent: 2 }, { sent: null }] } };
  const offs = [
    { id: "a1", avyayaId: "A", merchant: "Fresh Shop", code: "S-1", redeemedAtMs: ago(1) },
    { id: "a2", avyayaId: "B", merchant: "Fresh Shop", code: "S-1" },
    { id: "a3", avyayaId: "C", merchant: "Fresh Shop", code: "S-1" }, // the 4th S-1 offer was deleted
    { id: "b1", avyayaId: "A", merchant: "Fresh Shop", code: "S-2", redeemedAtMs: ago(1) },
    { id: "b2", avyayaId: "B", merchant: "Fresh Shop", code: "S-2", redeemedAtMs: ago(0) },
    { id: "x9", avyayaId: "Z", merchant: "Other Shop", code: "S-1", redeemedAtMs: ago(1) }, // not theirs
  ];
  const rows = R.buildCampaignSummary({ merchant, orders: [ord], offers: offs });
  const s1 = rows.find((r) => r.campaignCode === "S-1"), s2 = rows.find((r) => r.campaignCode === "S-2"), s3 = rows.find((r) => r.campaignCode === "S-3");
  assert.deepEqual([s1.launched, s1.received, s1.receivedRate, s1.availed, s1.availedRate], [4, 3, "75%", 1, "33.3%"]);
  assert.deepEqual([s2.launched, s2.received, s2.receivedRate, s2.availed, s2.availedRate], [2, 2, "100%", 2, "100%"]);
  assert.equal(s3.launched, "Not sent yet");
  assert.equal(s1.category, "Bigger baskets");
  const csv = R.reportCsv([], { merchant, summary: rows });
  assert.ok(csv.includes("Summary by campaign") && csv.includes("Offers launched,Customers received,Received / launched,Customers availed,Availed / received"));
  assert.ok(csv.includes("All campaigns,,,6,5,83.3%,3,60%"), "totals row: 6 launched, 5 received, 3 availed");
});

test("xlsx: the zip checksum matches the standard, and the workbook is a valid zip", () => {
  const X = require("./xlsxWriter");
  assert.equal(X.crc32(Buffer.from("123456789")).toString(16), "cbf43926"); // the published CRC-32 check value
  const rows = R.buildCampaignReport({ merchant, orders: [order], offers, invoices, now });
  const book = R.reportXlsx(rows, { merchant, summary: [] });
  assert.equal(book.slice(0, 2).toString(), "PK");
  assert.ok(book.includes(Buffer.from("xl/worksheets/sheet2.xml")));
});

test("the endpoint answers csv or xlsx, and refuses other formats", async () => {
  const x = await call(fns.downloadCampaignReport, { format: "xlsx" }, { apiKey: "key-r1" });
  assert.equal(x.status, 200);
  assert.ok(Buffer.isBuffer(x.body) && x.body.slice(0, 2).toString() === "PK");
  assert.equal((await call(fns.downloadCampaignReport, { format: "pdf" }, { apiKey: "key-r1" })).status, 422);
  assert.ok(String((await call(fns.downloadCampaignReport, { format: "csv" }, { apiKey: "key-r1" })).body).startsWith("\uFEFF"));
});
