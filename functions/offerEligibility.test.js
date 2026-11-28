// Run: node --test functions/offerEligibility.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateOfferValue, selectOfferToRedeem } = require("./offerEligibility");

const SALE = Date.parse("2026-11-20T13:00:00+05:30");
const base = { merchant: "Spice Junction", code: "AVY-SPICE-1", createdAtMs: SALE - 86400000, expiresAtMs: SALE + 86400000 };
const items = [
  { name: "Butter Chicken", qty: 1, unit: 420 },
  { name: "Naan", qty: 2, unit: 40 },
]; // subtotal 500
const dessertItems = [...items, { name: "Gulab Jamun", qty: 1, unit: 100 }]; // subtotal 600

function pick(offers, { posDiscount, list = items, subtotal = 500 } = {}) {
  return selectOfferToRedeem({ offers, merchantName: "Spice Junction", items: list, subtotal, posDiscount, saleTimeMs: SALE, country: "India" });
}

test("full-price sale (POS discount 0) redeems nothing — the offer-burning bug", () => {
  assert.equal(pick([{ ...base, pct: "10% OFF" }], { posDiscount: 0 }), null);
});

test("percent offer with a real discount is redeemed", () => {
  const r = pick([{ ...base, pct: "10% OFF" }], { posDiscount: 50 });
  assert.equal(r.value, 50);
});

test("category offer on a bill without that category redeems nothing", () => {
  assert.equal(pick([{ ...base, pct: "20% OFF", desc: "20% off desserts" }], { posDiscount: 50 }), null);
});

test("category offer applies only to the category items", () => {
  const r = pick([{ ...base, pct: "20% OFF", desc: "20% off desserts" }], { posDiscount: 20, list: dessertItems, subtotal: 600 });
  assert.equal(r.value, 20);
});

test("structured minSpend and 'over ₹' phrase are both honoured", () => {
  assert.equal(pick([{ ...base, pct: "10% OFF", minSpend: 600 }], { posDiscount: 50 }), null);
  assert.equal(pick([{ ...base, pct: "10% OFF", desc: "10% off on orders over ₹1,000" }], { posDiscount: 50 }), null);
});

test("capAmount limits the value", () => {
  assert.equal(evaluateOfferValue({ pct: "50% OFF", capAmount: 100 }, items, 500, "India"), 100);
});

test("chooses the offer closest to the POS discount, not the highest percent", () => {
  const ten = { ...base, code: "A", pct: "10% OFF" }; // ₹50
  const thirty = { ...base, code: "B", pct: "30% OFF", capAmount: 60 }; // ₹60 after cap
  const forty = { ...base, code: "C", pct: "40% OFF" }; // ₹200
  assert.equal(pick([forty, thirty, ten], { posDiscount: 50 }).offer.code, "A");
  assert.equal(pick([forty, thirty, ten], { posDiscount: 200 }).offer.code, "C");
});

test("skips offers without a code, from another merchant, redeemed, expired, or newer than the sale", () => {
  const bad = [
    { ...base, pct: "10% OFF", code: undefined },
    { ...base, pct: "10% OFF", merchant: "Other Cafe" },
    { ...base, pct: "10% OFF", redeemedAtMs: SALE - 1000 },
    { ...base, pct: "10% OFF", expiresAtMs: SALE - 1000 },
    { ...base, pct: "10% OFF", createdAtMs: SALE + 1000 },
  ];
  assert.equal(pick(bad, { posDiscount: 50 }), null);
});

test("perk offers with no bill value are never auto-redeemed", () => {
  assert.equal(pick([{ ...base, pct: "Free delivery" }], { posDiscount: 50 }), null);
});

test("free-item offer values the cheapest matching item", () => {
  const r = pick([{ ...base, pct: "Free Dessert" }], { posDiscount: 100, list: dessertItems, subtotal: 600 });
  assert.equal(r.value, 100);
});
