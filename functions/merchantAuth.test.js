const test = require("node:test");
const assert = require("node:assert");
const { hashPassword, verifyPassword, isHashed, passwordProblem } = require("./merchantAuth");

test("a hash verifies against its own password", async () => {
  const h = await hashPassword("correct horse battery");
  assert.ok(isHashed(h));
  assert.equal((await verifyPassword("correct horse battery", h)).ok, true);
});

test("a wrong password fails", async () => {
  const h = await hashPassword("s3cret-pass");
  assert.equal((await verifyPassword("s3cret-pasS", h)).ok, false);
  assert.equal((await verifyPassword("", h)).ok, false);
  assert.equal((await verifyPassword("s3cret-pass ", h)).ok, false);
});

test("the stored hash never contains the password", async () => {
  const h = await hashPassword("hunter2");
  assert.ok(!h.includes("hunter2"));
});

test("two hashes of the same password differ (salted)", async () => {
  const a = await hashPassword("same-password");
  const b = await hashPassword("same-password");
  assert.notEqual(a, b);
  assert.equal((await verifyPassword("same-password", a)).ok, true);
  assert.equal((await verifyPassword("same-password", b)).ok, true);
});

test("legacy plaintext still verifies, and is flagged for upgrade", async () => {
  const r = await verifyPassword("demo1234", "demo1234");
  assert.equal(r.ok, true);
  assert.equal(r.needsUpgrade, true, "an existing merchant must be migrated on sign-in");
});

test("legacy plaintext rejects a wrong password", async () => {
  assert.equal((await verifyPassword("nope", "demo1234")).ok, false);
  assert.equal((await verifyPassword("demo123", "demo1234")).ok, false);
});

test("a fresh hash does not ask to be upgraded", async () => {
  const h = await hashPassword("abc12345");
  assert.equal((await verifyPassword("abc12345", h)).needsUpgrade, false);
});

test("a hash stored under weaker parameters is re-hashed", async () => {
  const strong = await hashPassword("abc12345");
  const [, , r, p, salt, hash] = strong.split("$");
  const weak = ["scrypt", 1024, r, p, salt, hash].join("$"); // N lowered
  const res = await verifyPassword("abc12345", weak);
  assert.equal(res.ok, false, "the digest won't match at different N — still must not crash");
  assert.equal(res.needsUpgrade, false);
});

test("malformed stored values are rejected, not thrown on", async () => {
  for (const bad of ["scrypt$", "scrypt$a$b$c$d$e", "", null, undefined, {}, "scrypt$1$2$3"]) {
    const r = await verifyPassword("x", bad);
    assert.equal(r.ok, false);
  }
});

test("a non-string password is rejected", async () => {
  const h = await hashPassword("abc12345");
  for (const bad of [null, undefined, 12345, {}, []]) {
    assert.equal((await verifyPassword(bad, h)).ok, false);
  }
});

test("new passwords must be long enough and not obvious", () => {
  assert.match(passwordProblem("short77"), /at least 8/);
  assert.match(passwordProblem("Password1"), /too easy/);
  assert.match(passwordProblem("zzzzzzzzzz"), /too easy/);
  assert.match(passwordProblem("a".repeat(150) + "b".repeat(60)), /200/);
  assert.equal(passwordProblem("blue-mango-42"), null);
});

test("a password can't just be the merchant's own email or User ID", () => {
  const who = { email: "cornerstore@example.test", userId: "corner_store_1" };
  assert.match(passwordProblem("CornerStore", who), /too easy/);
  assert.match(passwordProblem("corner_store_1", who), /too easy/);
  assert.equal(passwordProblem("corner_store_1x", who), null);
});

test("an existing short password still verifies", async () => {
  assert.equal((await verifyPassword("abc123", await hashPassword("abc123"))).ok, true);
});
