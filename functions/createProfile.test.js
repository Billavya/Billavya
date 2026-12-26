// Signing up in the app: the server makes the ID, and no two accounts share one.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { col, call } = require("./testing/fakeFirebase");
const fns = require("./index");

const signUp = (email, body = {}) => call(fns.createProfile, body, { apiKey: "id:" + email });

test("each new account gets its own ID, whatever the phone sends", async () => {
  const a = (await signUp("Ann@x.com", { firstName: " Ann ", lastName: "Lee", device: { os: "ios", big: "x".repeat(500), bad: { a: 1 } } })).body.profile;
  assert.match(a.avyayaId, /^AVY-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.deepEqual([a.email, a.userId, a.firstName, a.device.os, a.device.big.length, a.device.bad], ["ann@x.com", "ann@x.com", "Ann", "ios", 100, undefined]);
  const b = (await signUp("bob@x.com", { firstName: "Bob", lastName: "Lee", avyayaId: a.avyayaId, email: "ann@x.com", dynamicQr: true })).body.profile;
  assert.notEqual(b.avyayaId, a.avyayaId);
  assert.deepEqual([b.email, b.dynamicQr], ["bob@x.com", undefined]);
  assert.deepEqual(col("profiles").get("bob@x.com"), b);
});

test("asking again returns the same profile and changes nothing", async () => {
  const first = (await signUp("cat@x.com", { firstName: "Cat" })).body.profile;
  assert.deepEqual((await signUp("cat@x.com", { firstName: "Other" })).body.profile, first);
  const [x, y] = await Promise.all([signUp("dan@x.com"), signUp("dan@x.com")]);
  assert.equal(x.body.profile.avyayaId, y.body.profile.avyayaId);
});

test("an ID already on a profile or a receipt is never given out", async (t) => {
  col("profiles").set("old@x.com", { avyayaId: "AVY-AAAA-AAAA" });
  col("invoices").set("old", { avyayaId: "AVY-BBBB-BBBB" });
  let n = 0;
  t.mock.method(crypto, "randomInt", () => Math.floor(n++ / 8)); // all A, then all B, then all C
  assert.equal((await signUp("eve@x.com")).body.profile.avyayaId, "AVY-CCCC-CCCC");
});

test("only a signed-in account can ask", async () => {
  assert.equal((await call(fns.createProfile, {}, {})).status, 401);
  assert.equal((await call(fns.createProfile, {}, { apiKey: "nonsense" })).status, 401);
  assert.equal((await call(fns.createProfile, {}, { apiKey: "id:" })).status, 401);
});
