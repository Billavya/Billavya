const test = require("node:test");
const assert = require("node:assert");
const { merchantCountry, signupCountry } = require("./merchantCountry");

test("a merchant's supported country is used as is", () => {
  assert.equal(merchantCountry({ country: "Canada" }), "Canada");
  assert.equal(merchantCountry({ country: "India" }), "India");
});

test("a merchant with no country, or an unknown one, gets null — never a guess", () => {
  assert.equal(merchantCountry({}), null);
  assert.equal(merchantCountry({ country: "" }), null);
  assert.equal(merchantCountry({ country: "canada" }), null);
  assert.equal(merchantCountry({ country: "USA" }), null);
  assert.equal(merchantCountry(null), null);
});

test("sign-up: no country sent (India-only campaign pages) saves India", () => {
  assert.equal(signupCountry(undefined), "India");
  assert.equal(signupCountry(""), "India");
  assert.equal(signupCountry("  "), "India");
});

test("sign-up: a supported country is saved, an unsupported one is refused", () => {
  assert.equal(signupCountry("Canada"), "Canada");
  assert.equal(signupCountry(" India "), "India");
  assert.equal(signupCountry("US"), null);
  assert.equal(signupCountry("canada"), null);
});
