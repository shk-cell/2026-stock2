const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createAccessGuard, CLOSED_MESSAGE } = require("./access-guard.cjs");

function context({ enabled = false, missing = false, admin = false, transactionEnabled = enabled } = {}) {
  const writes = [];
  const setting = value => ({ exists: !missing, data: () => ({ enabled: value }) });
  const settingsRef = { get: async () => setting(enabled) };
  const users = { orderBy: () => ({ limit: () => ({ get: async () => ({ forEach() {} }) }) }),
    doc: () => ({ collection: () => ({ doc: () => ({}) }) }) };
  const db = {
    collection: name => name === "siteSettings" ? { doc: () => settingsRef } : users,
    runTransaction: async callback => callback({
      get: async ref => ref === settingsRef ? setting(transactionEnabled)
        : { exists: true, data: () => ({ role: "student", cash: 70000, qty: 10, price: 100 }) },
      set: (...args) => writes.push(args), delete: (...args) => writes.push(args)
    })
  };
  const auth = { verifyIdToken: async token => {
    if (token === "invalid") throw new Error("Invalid token");
    return { uid: "test", email: "test@example.invalid", admin };
  } };
  const adminSdk = { apps: [true], firestore: Object.assign(() => db,
    { FieldValue: { serverTimestamp: () => "timestamp" } }), auth: () => auth };
  const sandbox = { exports: {}, console: { error() {} }, __fetch: async () => ({
    json: async () => ({ chart: { result: [{ meta: { regularMarketPrice: 100, currency: "USD" } }] } })
  }), require: name => {
    if (name === "firebase-functions/v2/https") return { onRequest: (_, handler) => handler };
    if (name === "firebase-admin") return adminSdk;
    if (name === "./access-guard.cjs") return { createAccessGuard, CLOSED_MESSAGE };
    if (name === "./account-access.cjs") return require("./account-access.cjs");
    if (name === "node:crypto") return require("node:crypto");
    throw new Error(name);
  } };
  // Replace only the dynamic network dependency with the deterministic quote fixture.
  const source = fs.readFileSync(__dirname + "/index.js", "utf8")
    .replaceAll('(await import("node-fetch")).default', '__fetch');
  vm.runInNewContext(source, sandbox);
  return { handlers: sandbox.exports, writes, db };
}

async function invoke(handler, { token = "student", method = "GET", data = {} } = {}) {
  const response = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }, send(body) { this.body = body; return this; } };
  await handler({ method, headers: token ? { authorization: `Bearer ${token}` } : {}, query: {}, body: { data } }, response);
  return response;
}

for (const name of ["quote", "getRanking", "tradeStock"]) {
  test(`${name}: OFF rejects students before any account write`, async () => {
    const { handlers, writes } = context();
    const res = await invoke(handlers[name], { method: name === "tradeStock" ? "POST" : "GET" });
    assert.equal(res.statusCode, 403);
    assert.equal((res.body.data || res.body).code, "SITE_CLOSED");
    assert.equal(writes.length, 0);
  });
  test(`${name}: OPTIONS still supports cross-origin requests`, async () => {
    assert.equal((await invoke(context().handlers[name], { method: "OPTIONS", token: null })).statusCode, 204);
  });
}

test("Missing setting remains closed", async () => {
  const c = context({ missing: true });
  await assert.rejects(createAccessGuard(c.db)({ admin: false }), { code: "SITE_CLOSED" });
});
test("Only boolean true opens access", async () => {
  const c = context({ enabled: "true" });
  await assert.rejects(createAccessGuard(c.db)({}), { code: "SITE_CLOSED" });
});
test("Administrator can still view ranking while OFF", async () => {
  const res = await invoke(context({ admin: true }).handlers.getRanking);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
});
test("ON retains the existing successful trade behavior", async () => {
  const c = context({ enabled: true });
  const res = await invoke(c.handlers.tradeStock, { method: "POST", data: { type: "BUY", symbol: "AAPL", qty: 1 } });
  assert.equal(res.body.data.success, true);
  assert.equal(c.writes.length, 3);
});
test("Switching OFF during price fetch prevents transaction writes", async () => {
  const c = context({ enabled: true, transactionEnabled: false });
  const res = await invoke(c.handlers.tradeStock, { method: "POST", data: { type: "SELL", symbol: "AAPL", qty: 1 } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.data.code, "SITE_CLOSED");
  assert.equal(c.writes.length, 0);
});
test("Unauthenticated requests cannot use ranking", async () => {
  const res = await invoke(context().handlers.getRanking, { token: null });
  assert.equal(res.statusCode, 401);
});

test("Student cannot change the operation switch", async () => {
  const res = await invoke(context().handlers.setSiteAccess, { method: "POST", data: { enabled: true } });
  assert.equal(res.statusCode, 403);
});

const { closeStudentAccounts, prepareReopen, rollbackReopen } = require("./account-access.cjs");
function accountFixture() {
  const records = new Map([
    ["student", { uid: "student", email: "student@example.invalid", disabled: false }],
    ["previously-disabled", { uid: "previously-disabled", email: "blocked@example.invalid", disabled: true }],
    ["admin", { uid: "admin", email: "admin@example.invalid", disabled: false, customClaims: { admin: true } }]
  ]);
  const markers = new Map();
  const auth = { listUsers: async () => ({ users: [...records.values()] }),
    updateUser: async (uid, patch) => Object.assign(records.get(uid), patch),
    revokeRefreshTokens: async () => {}, getUser: async uid => records.get(uid) };
  const db = { collection: name => name === "users" ? { get: async () => ({ docs:
    [...records.values()].map(user => ({ id: user.email, data: () => ({ role: "student" }) })) }) }
    : { doc: uid => ({ set: async value => markers.set(uid, value) }),
      get: async () => ({ docs: [...markers.keys()].map(id => ({ id, ref: id })) }) } };
  return { auth, db, records, markers };
}
test("OFF disables student login and preserves administrator access", async () => {
  const f = accountFixture();
  await closeStudentAccounts(f.auth, f.db);
  assert.equal(f.records.get("student").disabled, true);
  assert.equal(f.records.get("admin").disabled, false);
  assert.deepEqual([...f.markers.keys()], ["student"]);
});
test("ON only enables accounts disabled by the site switch", async () => {
  const f = accountFixture();
  await closeStudentAccounts(f.auth, f.db);
  const activated = [];
  await prepareReopen(f.auth, f.db, activated);
  assert.equal(f.records.get("student").disabled, false);
  assert.equal(f.records.get("previously-disabled").disabled, true);
  assert.deepEqual(activated, ["student"]);
});
test("Failed reopening can restore the disabled state", async () => {
  const f = accountFixture();
  await closeStudentAccounts(f.auth, f.db);
  const activated = [];
  await prepareReopen(f.auth, f.db, activated);
  await rollbackReopen(f.auth, activated);
  assert.equal(f.records.get("student").disabled, true);
});
