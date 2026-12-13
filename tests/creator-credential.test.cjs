const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");

const out = fs.mkdtempSync(path.join(os.tmpdir(), "open-overskill-credential-"));
after(() => fs.rmSync(out, { recursive: true, force: true }));
for (const name of ["pilot-security", "creator-provisioning"]) {
  const source = fs.readFileSync(path.join(__dirname, "..", "lib", name + ".ts"), "utf8");
  fs.writeFileSync(path.join(out, name + ".js"), ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText);
}
const { acceptCreatorProvision, creatorCredentialExpiry, requireCurrentCreatorCredential } = require(path.join(out, "creator-provisioning.js"));
const { requireCreator } = require(path.join(out, "pilot-security.js"));

const expiry = "2099-02-18T15:04:02-05:00";
const deadline = Date.parse("2099-02-18T20:04:02Z");
function response(id, key, expiresAt = expiry) {
  return {
    team: { id: 4 }, creator: { id: 2, external_creator_id: "creator-42" }, replayed: key === null,
    api_key: { id, key, scope: "read_write", expires_at: expiresAt, recovery_required: key === null },
  };
}
function accept(session, payload, recovering = false) {
  return acceptCreatorProvision(session, payload, false, recovering, "creator-42");
}

test("credential deadline is independent of browser session and inclusive at expiry", () => {
  const session = { mode: "live", expiresAt: 0 };
  const publicInfo = accept(session, response(7, "confidential"));
  assert.equal(session.creatorBinding.expiresAt, expiry);
  assert.equal(publicInfo.api_key.expires_at, expiry);
  assert.equal(JSON.stringify(publicInfo).includes("confidential"), false);
  assert.deepEqual(creatorCredentialExpiry(publicInfo, deadline - 1), { expiresAt: expiry, expired: false });
  assert.deepEqual(creatorCredentialExpiry(publicInfo, deadline), { expiresAt: expiry, expired: true });
  assert.throws(() => requireCurrentCreatorCredential(publicInfo, deadline), { code: "creator_key_expired", status: 409 });
  session.provisioned.api_key.expires_at = "2001-01-01T00:00:00Z";
  assert.throws(() => requireCreator(session), { code: "creator_key_expired" });
});

test("legacy records may omit the deadline, malformed or expired credentials cannot be installed", () => {
  assert.deepEqual(creatorCredentialExpiry({ api_key: {} }), { expiresAt: null, expired: false });
  assert.deepEqual(creatorCredentialExpiry({ api_key: { expires_at: null } }), { expiresAt: null, expired: false });
  const session = { mode: "live" };
  for (const value of ["", 20261213, "01/02/2099", "2099-02-30T00:00:00Z", "2099-01-01T00:00:00", "2099-11-15T24:00:00Z"]) {
    assert.throws(() => accept(session, response(7, "confidential", value)), { code: "invalid_creator_response" });
  }
  assert.throws(() => accept(session, response(7, "confidential", "2001-01-01T00:00:00Z")), { code: "creator_key_expired" });
  assert.deepEqual(session, { mode: "live" });
});

test("lookup metadata never extends a credential or silently binds a stale secret to a replacement key", () => {
  const session = { mode: "live" };
  accept(session, response(7, "original"));
  assert.equal(accept(session, response(7, null)).recoveryRequired, false);
  assert.equal(session.creatorKey, "original");
  assert.equal(accept(session, response(8, null)).recoveryRequired, true);
  assert.equal(session.creatorKey, undefined);
  assert.equal(session.creatorBinding.keyId, 8);
  for (const later of [null, "2099-03-01T00:00:00Z"]) {
    assert.throws(() => accept(session, response(9, "replacement", later), true), { code: "invalid_creator_response" });
    assert.equal(session.creatorKey, undefined);
    assert.equal(session.creatorBinding.keyId, 8);
  }
  const recovered = accept(session, response(9, "replacement"), true);
  assert.equal(recovered.recoveryRequired, false);
  assert.equal(session.creatorBinding.expiresAt, expiry);
  assert.equal(session.creatorKey, "replacement");
  assert.equal(JSON.stringify(recovered).includes("replacement"), false);
});
