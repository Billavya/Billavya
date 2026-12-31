const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const A = require("./campaignAudience");

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 23, 17);
const shop = { businessName: "My Store", category: "Groceries", country: "Canada", city: "Toronto", province: "Ontario", address: "1 St, Toronto" };
const crit = (code, value, more) => ({ code, value, label: code, discountPct: 10, capAmount: 20, ...more });
const line = (criteria, more) => ({ code: "AVY-MYS-DEC-52-01-01", validUntil: "2026-12-30", weeks: 1, tier: { key: "custom", label: "Custom" }, criteria, ...more });
const plan = (lines, more) => ({ mode: "dense", tierKey: "custom", lines, ...more });
const read = (p, m = shop) => A.readPlan(p, m, NOW);

test("every parameter on the page has a rule on the server, on the same plan", () => {
  const page = fs.readFileSync(path.join(__dirname, "../merchant-portal/index.html"), "utf8");
  const cats = page.slice(page.indexOf("var CRITERIA_DATA = {"), page.indexOf("var CITY_OPTIONS_BY_COUNTRY"));
  const rules = A.matchingRules(NOW, A.zoneClock("UTC"));
  for (const c of ["Food", "Groceries"]) {
    const cat = cats.slice(cats.indexOf(`    ${c}: {`));
    for (const t of ["basic", "standard", "premium"]) {
      const block = cat.slice(cat.indexOf(`      ${t}: [`));
      const codes = [...block.slice(0, block.indexOf("\n      ],")).matchAll(/code: "(\w+)"/g)].map((m) => m[1]);
      assert.ok(codes.length > 5);
      assert.deepEqual(Object.keys(rules[c][t]).sort(), codes.sort(), `${c} ${t}`);
    }
  }
});

test("the page and the server word an offer the same way", () => {
  const page = fs.readFileSync(path.join(__dirname, "../merchant-portal/index.html"), "utf8");
  const src = /function offerTerms\([\s\S]*?\n  }/.exec(page)[0];
  const pageTerms = new Function(src + "; return offerTerms;")();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const min of [0, 60, 1500]) assert.equal(pageTerms(min, "$", 1200, NOW), A.offerTerms(min, "$", 1200, NOW, zone));
});

test("plans that can't be sent are refused before payment", () => {
  assert.ok(read(plan([line([crit("LAP", "30 days")])])).plan);
  const bad = {
    "no plan": null,
    "no campaigns": plan([]),
    "no parameters": plan([line([])]),
    "unknown parameter": plan([line([crit("ZZZ", "1")])]),
    "inherited name": plan([line([crit("toString", "1")])]),
    "parameter above the plan paid for": plan([line([crit("LTV", "Top 10%")])], { tierKey: "basic" }),
    "made-up plan": plan([line([crit("LAP", "30 days")])], { tierKey: "free" }),
    "no discount": plan([line([crit("LAP", "30 days", { discountPct: 0 })])]),
    "no cap": plan([line([crit("LAP", "30 days", { capAmount: "" })])]),
    "past end date": plan([line([crit("LAP", "30 days")], { validUntil: "2026-12-22" })]),
    "bad code": plan([line([crit("LAP", "30 days")], { code: "X" })]),
    "only a parameter with no data": plan([line([crit("REF", "Last 3 months")])]),
    "an option longer than 90 days": plan([line([crit("REC", "12 months")])]),
    "an unbounded option": plan([line([crit("NEV", "All time")])]),
    "a cart campaign longer than paid for": plan([line([crit("LAP", "30 days")], { validUntil: "2027-01-20" })], { mode: "cart" }),
  };
  for (const [why, p] of Object.entries(bad)) assert.equal(typeof read(p).problem, "string", why);
  assert.ok(read(plan([line([crit("REF", "Last 3 months"), crit("LAP", "30 days")])])).plan, "no-data parameter next to a working one");
});

test("a cart is priced by parameters times weeks", () => {
  const c = [crit("LAP", "30 days"), crit("FRQ", "3")];
  const cart = read(plan([line(c, { weeks: 2, validUntil: "2027-01-06" }), line([c[0]])], { mode: "cart" })).plan;
  assert.equal(A.pricedCount(cart), 5);
  assert.equal(A.pricedCount(read(plan([line(c)])).plan), 2);
});

test("days, hours and end dates are the shop's, not the server's", () => {
  assert.equal(A.merchantTimeZone(shop), "America/Toronto");
  assert.equal(A.merchantTimeZone({ country: "Canada", province: "British Columbia" }), "America/Vancouver");
  assert.equal(A.merchantTimeZone({ country: "Canada", address: "5 Ave, Calgary" }), "America/Edmonton");
  assert.equal(A.merchantTimeZone({}), "Asia/Kolkata");
  // 7:30 pm in Toronto is already tomorrow in UTC.
  const at = (d) => Date.UTC(2026, 11, d, 0, 30);
  const receipts = [3, 10, 17].map((d) => ({ avyayaId: "eve", createdAtMs: at(d), total: 20, items: [], merchant: "My Store" }));
  const got = A.chooseAudience(read(plan([line([crit("EVE", "6 pm")])])).plan, shop, receipts, [], NOW);
  assert.deepEqual(got.lines[0].matched, ["eve"]);
  const offer = A.buildOffer(line([crit("LAP", "30 days")]), shop, NOW);
  assert.equal(new Date(offer.expiresAtMs).toISOString(), "2026-12-31T04:59:59.000Z");
  assert.equal(offer.exp, "Ends Dec 30");
  assert.equal(offer.expiresAtMs - NOW < 8 * DAY, true);
});

// ---- campaigns only ever use the last 90 days -------------------------------------------
test("every period a merchant can pick, on every campaign page, is 90 days or less", () => {
  for (const file of ["../merchant-portal/index.html", "../campaign-restaurant/index.html", "../campaign-groceries/index.html"]) {
    const page = fs.readFileSync(path.join(__dirname, file), "utf8");
    for (const m of page.matchAll(/options: \[([^\]]*)\][^}]*?(?:code: "(\w+)")?/g)) {
      if (["BDAY", "EVE"].includes(m[2])) continue; // periods to come, not periods looked back on
      for (const o of m[1].match(/"[^"]*"/g) || []) assert.ok(!(A.lookbackDays(o.slice(1, -1)) > A.WINDOW_DAYS), `${file}: ${o}`);
    }
    for (const u of page.matchAll(/use: \[(\[.*?\])\],/g)) for (const [, code, v] of u[1].matchAll(/\["(\w+)", "([^"]+)"\]/g)) assert.ok(!(A.lookbackDays(v) > A.WINDOW_DAYS), `${file} card default ${code} ${v}`);
  }
});

test("matching ignores invoices older than 90 days", () => {
  const ago = (d) => NOW - d * DAY;
  const bill = (id, d) => ({ avyayaId: id, merchant: "My Store", createdAtMs: ago(d), total: 40, items: [] });
  const inv = [bill("OLD", 120), bill("OLD", 100), bill("EDGE", 90), bill("NEW", 5), { ...bill("ELSEWHERE", 20), merchant: "Other Store" }];
  const who = (criteria) => A.chooseAudience(plan([line(criteria)]), shop, inv, [], NOW).lines[0].matched.sort();
  assert.deepEqual(who([crit("NEV", "90 days")]), ["ELSEWHERE"], "shopped in the category in the last 90 days, but not here; OLD is outside the data altogether");
  assert.deepEqual(who([crit("REC", "3 months")]), ["EDGE", "NEW"], "a bill exactly 90 days old still counts");
  assert.equal(A.chooseAudience(plan([line([crit("REC", "3 months")])]), shop, inv, [], NOW).totalCustomers, 3, "OLD is not counted at all");
});

test("decline, rising spend and aisle fall compare the last 45 days with the 45 before", () => {
  const ago = (d) => NOW - d * DAY;
  const bill = (id, d, total = 40, items = []) => ({ avyayaId: id, merchant: "My Store", createdAtMs: ago(d), total, items });
  const inv = [bill("SLOWER", 80), bill("SLOWER", 70), bill("SLOWER", 60), bill("SLOWER", 10),
               bill("GROWER", 80, 20), bill("GROWER", 20, 60), bill("STEADY", 80), bill("STEADY", 20)];
  const who = (c) => A.chooseAudience(plan([line([c])]), shop, inv, [], NOW).lines[0].matched.sort();
  assert.deepEqual(who(crit("VDC", "50%+ fewer visits")), ["SLOWER"]);
  assert.deepEqual(who(crit("GRW", "50%+ growth")), ["GROWER"]);
});

test("how far back an option looks", () => {
  assert.equal(A.lookbackDays("90 days"), 90);
  assert.equal(A.lookbackDays("3 months"), 90);
  assert.equal(A.lookbackDays("2 visits in 8 weeks"), 56);
  assert.equal(A.lookbackDays("All time"), Infinity);
  assert.equal(A.lookbackDays("Top 10%"), null);
});
