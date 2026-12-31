// An in-memory stand-in for Firebase and Stripe, so tests can run the real
// endpoints in index.js without touching the network or the live database.
// Load this before index.js. Covers only what the tests use.
const store = {};
const DEL = Symbol("delete");
const col = (n) => (store[n] ||= new Map());
let nextId = 1;
const snapOf = (c, id) => { const v = col(c).get(id); return { id, ref: docRef(c, id), exists: !!v, data: () => v && { ...v } }; };
const docRef = (c, id) => ({
  id,
  get: async () => snapOf(c, id),
  set: async (v) => { col(c).set(id, { ...v }); },
  create: async (v) => {
    if (hooks.beforeCreate) hooks.beforeCreate(c, v);
    if (col(c).has(id)) throw Object.assign(new Error("exists"), { code: 6 });
    col(c).set(id, { ...v });
  },
  update: async (v) => {
    const cur = { ...col(c).get(id), ...v };
    for (const k of Object.keys(cur)) if (cur[k] === DEL) delete cur[k];
    col(c).set(id, cur);
  },
  delete: async () => { col(c).delete(id); },
});
const query = (c, filters = [], max = Infinity) => ({
  where: (f, op, val) => query(c, [...filters, [f, op, val]], max),
  limit: (n) => query(c, filters, n),
  select: () => query(c, filters, max),
  count: () => ({ get: async () => ({ data: () => ({ count: 0 + matching(c, filters, max).length }) }) }),
  get: async () => { const docs = matching(c, filters, max); return { empty: !docs.length, size: docs.length, docs }; },
});
const matching = (c, filters, max) =>
  [...col(c)].filter(([, v]) => filters.every(([f, op, val]) => (op === "==" ? v[f] === val : op === "in" ? val.includes(v[f]) : typeof v[f] !== typeof val ? false : op === "<=" ? v[f] <= val : v[f] > val))).slice(0, max).map(([id]) => snapOf(c, id));
/** Tests set these to simulate a failure partway through. */
const hooks = { beforeCreate: null };
let queue = Promise.resolve(); // transactions run one at a time, as if they conflicted
const db = {
  settings() {},
  collection: (c) => ({
    ...query(c),
    doc: (id) => docRef(c, id || "auto" + nextId++),
    add: async (v) => { const r = docRef(c, "m" + nextId++); await r.set(v); return r; },
  }),
  runTransaction: (fn) => {
    const run = queue.then(() => fn({ get: (r) => r.get(), set: (r, v) => r.set(v), update: (r, v) => r.update(v), delete: (r) => r.delete() }));
    queue = run.catch(() => {});
    return run;
  },
  bulkWriter: () => { const jobs = []; return { create: (r, v) => { const p = r.create(v); jobs.push(p.catch(() => {})); return p; }, close: () => Promise.all(jobs) }; },
};
const firestore = Object.assign(() => db, { FieldValue: { delete: () => DEL } });
const stub = (name, exports) => { const f = require.resolve(name); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
stub("firebase-admin", { initializeApp() {}, firestore, auth: () => ({ verifyIdToken: async (t) => { if (!t.startsWith("id:")) throw new Error("bad token"); const [email, unverified] = t.slice(3).split("?"); return { email, email_verified: unverified === undefined }; }, createCustomToken: async () => "tok", revokeRefreshTokens: async () => {} }), messaging: () => ({}), storage: () => ({}) });
stub("firebase-functions/v2/https", { onRequest: (...a) => a.at(-1) });
stub("firebase-functions/v2/scheduler", { onSchedule: (...a) => a.at(-1) });
stub("firebase-functions/v2/firestore", { onDocumentCreated: (...a) => a.at(-1), onDocumentWritten: (...a) => a.at(-1) });
stub("firebase-functions/params", { defineSecret: () => ({ value: () => "test" }) });

const stripe = { sessions: new Map(), refunds: [], refundError: null };
stub("stripe", class {
  checkout = { sessions: {
    create: async (o) => {
      const s = { id: "cs_test_" + String(nextId++).padStart(12, "0"), url: "https://stripe.test", payment_status: "unpaid", payment_intent: "pi_" + nextId, metadata: o.metadata, amount_total: o.line_items[0].price_data.unit_amount * o.line_items[0].quantity, currency: o.line_items[0].price_data.currency };
      stripe.sessions.set(s.id, s);
      return s;
    },
    list: async ({ payment_intent }) => ({ data: [...stripe.sessions.values()].filter((s) => s.payment_intent === payment_intent) }),
    retrieve: async (id) => { if (!stripe.sessions.has(id)) throw Object.assign(new Error("no such session"), { statusCode: 404 }); return { ...stripe.sessions.get(id) }; },
  } };
  refunds = { create: async (o, { idempotencyKey }) => {
    if (stripe.refundError) throw stripe.refundError;
    if (!stripe.refunds.some((r) => r.idempotencyKey === idempotencyKey)) stripe.refunds.push({ ...o, idempotencyKey });
    return { id: "re_" + idempotencyKey };
  } };
  webhooks = { constructEvent: (raw) => JSON.parse(raw) };
});

/** Calls an endpoint the way a browser would; returns { status, body }. */
async function call(fn, body, { apiKey, method = "POST", rawBody } = {}) {
  const out = {};
  const res = { set() { return res; }, status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; }, send(b) { out.body = b; return res; } };
  await fn({ method, body, rawBody, headers: {}, query: {}, get: (h) => (h === "Authorization" && apiKey ? "Bearer " + apiKey : "") }, res);
  return out;
}

module.exports = { col, hooks, stripe, call };
