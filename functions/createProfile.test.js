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

test("an older profile, stored under a user name, moves to its owner's email with everything in it", async () => {
  const old = { userId: "fay", email: "fay@x.com", firstName: "Fay", avyayaId: "AVY-FAYE-2222", createdAtMs: 5, city: "Toronto", loyaltyCards: [{ id: "1" }] };
  col("profiles").set("fay", old);
  // Signing up isn't proof that the email is theirs.
  assert.deepEqual((await signUp("fay@x.com?new", { firstName: "Thief" })).body, { success: true, profile: null });
  assert.deepEqual([col("profiles").has("fay@x.com"), col("profiles").get("fay")], [false, old]);
  const got = (await signUp("Fay@x.com", { firstName: "" })).body.profile;
  assert.deepEqual(got, { ...old, movedFrom: "fay" });
  assert.deepEqual([col("profiles").has("fay"), col("profiles").get("fay@x.com").avyayaId], [false, "AVY-FAYE-2222"]);
  assert.deepEqual((await signUp("fay@x.com")).body.profile, got);
});

test("two older profiles with one email: the newer moves and the other is left alone", async () => {
  col("profiles").set("gus1", { email: "gus@x.com", avyayaId: "AVY-GUSA-2222", createdAtMs: 1 });
  col("profiles").set("gus2", { email: "gus@x.com", avyayaId: "AVY-GUSB-2222", createdAtMs: 2 });
  assert.equal((await signUp("gus@x.com")).body.profile.avyayaId, "AVY-GUSB-2222");
  assert.equal(col("profiles").get("gus1").avyayaId, "AVY-GUSA-2222");
});
