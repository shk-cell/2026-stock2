const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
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

test("Students and unauthenticated callers cannot change login state", async () => {
  for (const signedIn of [false, true]) {
    const f = accountFixture();
    f.auth.verifyIdToken = async () => ({ admin: false });
    const adminSdk = { apps: [true], firestore: () => f.db, auth: () => f.auth };
    const sandbox = { exports: {}, console, require: name => {
      if (name === "firebase-functions/v2/https") return { onRequest: (_, handler) => handler };
      if (name === "firebase-admin") return adminSdk;
      return require(name);
    } };
    vm.runInNewContext(fs.readFileSync(__dirname + "/index.js", "utf8"), sandbox);
    const response = { set() { return this; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
    await sandbox.exports.createUser({ method: "POST", headers: signedIn ? { authorization: "Bearer fixture" } : {},
      body: { data: { action: "SET_SITE_ACCESS", enabled: true } } }, response);
    assert.equal(response.statusCode, signedIn ? 403 : 401);
    assert.equal(f.markers.size, 0);
  }
});
