const assert = require("node:assert/strict");
const { test, after } = require("node:test");
const { spawnSync } = require("node:child_process");
const { randomBytes, createHash } = require("node:crypto");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync, backup } = require("node:sqlite");
const ts = require("typescript");

const root = join(__dirname, "..");
const tmp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "restore-private-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
for (const name of ["customer-store", "customer-configuration", "pilot-security"]) {
  const source = fs.readFileSync(join(root, "lib", name + ".ts"), "utf8");
  fs.writeFileSync(join(tmp, name + ".js"), ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText);
}
const { CustomerStore } = require(join(tmp, "customer-store.js"));
const secret = randomBytes(32).toString("base64");
const sensitive = ["restore-private-", "test-user@example.invalid", "redaction-canary", secret];
fs.writeFileSync(join(tmp, ".env.local"), "OPEN_OVERSKILL_ENCRYPTION_KEY=" + secret + "\n");

async function fixture(mode = "demo", ready = true) {
  const source = fs.mkdtempSync(join(tmp, "source-"));
  const dir = fs.mkdtempSync(join(tmp, "copy-"));
  const file = join(dir, "customers-" + mode + ".sqlite");
  const key = join(dir, "demo-encryption-key");
  const previous = process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
  let store;
  try {
    if (mode === "live") process.env.OPEN_OVERSKILL_ENCRYPTION_KEY = secret;
    else delete process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
    store = new CustomerStore(source, mode);
  } finally {
    if (previous === undefined) delete process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
    else process.env.OPEN_OVERSKILL_ENCRYPTION_KEY = previous;
  }
  try {
    const user = store.upsertIdentity({ issuer: "https://example.invalid", subject: "redaction-canary",
      name: "redaction-canary", email: "test-user@example.invalid", emailVerified: true });
    sensitive.push(user.id);
    if (ready) store.saveCreator(user.id, { key: "redaction-canary", provisioned: { team: { id: 11 } } });
    const until = Date.now() + 600000;
    const session = store.createSession(user.id, until);
    sensitive.push(session);
    store.allowRenewal(session, 3, until);
    store.claimOperation(user.id, "app-write");
    store.saveApp(user.id, { id: "a", userId: user.id, submissionState: "unknown", updatedAt: "now" });
    store.beginPurchase({ id: "p", userId: user.id, checkoutState: "submitting", createdAt: "now" });
    const db = new DatabaseSync(join(source, "customers-" + mode + ".sqlite"), { readOnly: true });
    try { await backup(db, file); } finally { db.close(); }
    fs.chmodSync(file, 0o600);
    if (mode === "demo") fs.copyFileSync(join(source, "demo-encryption-key"), key);
  } finally { store.close(); }
  return { dir, file, key };
}

function run(args, ok = false, env = {}) {
  const r = spawnSync(process.execPath, [join(root, "scripts/check-restore.mjs"), ...args], {
    cwd: tmp, encoding: "utf8", env: { PATH: process.env.PATH, ...env },
  });
  for (const value of sensitive) assert.ok(!(r.stdout + r.stderr).includes(value), "private value leaked");
  const json = JSON.parse(r.stdout);
  assert.equal(r.status, ok ? 0 : 1, json.reason);
  assert.equal(json.verified, ok);
  if (!ok) assert.deepEqual(Object.keys(json), ["verified", "reason"]);
  return json;
}
function fingerprint(dir) {
  return fs.readdirSync(dir).map(name => {
    const path = join(dir, name);
    return [name, fs.lstatSync(path).ctimeMs, createHash("sha256").update(fs.readFileSync(path)).digest("hex")];
  });
}

test("standalone online backup authenticates the stored key and returns only aggregate counts without sidecars or writes", async () => {
  const { dir } = await fixture();
  const before = fingerprint(dir);
  const json = run(["--demo", dir], true);
  assert.deepEqual(json, { verified: true, mode: "demo", counts: {
    verifiedCreators: 1, pendingRenewals: 0, activeSessions: 1, pendingLogins: 0, renewalGrants: 1,
    pausedCreators: 0, writeLocks: 1, unsettledCreators: 0, unsettledApps: 1, activePurchases: 1,
  } });
  assert.deepEqual(fingerprint(dir), before);
});

test("live requires the explicit mode and matching environment key, ignoring dotenv and demo key", async () => {
  const { dir, key, file } = await fixture("live");
  fs.writeFileSync(key, Buffer.from(secret, "base64"), { mode: 0o600 });
  for (const args of [[], [dir], ["--production", dir], ["--live", dir, secret], ["--live", "."], ["--demo", dir]]) run(args);
  const args = ["--live", dir];
  const before = fingerprint(dir);
  assert.equal(run(args).reason, "missing_or_invalid_key");
  assert.equal(run(args, false, { OPEN_OVERSKILL_ENCRYPTION_KEY: randomBytes(32).toString("base64") }).reason, "creator_authentication_failed");
  assert.equal(run(args, true, { OPEN_OVERSKILL_ENCRYPTION_KEY: secret }).mode, "live");
  assert.deepEqual(fingerprint(dir), before);
  fs.renameSync(file, join(dir, "customers-demo.sqlite"));
  assert.equal(run(["--demo", dir]).reason, "customer_mode_mismatch");
});

test("missing demo key is never generated and no ready creator cannot prove decryption", async () => {
  const { dir, key } = await fixture("demo", false);
  assert.equal(run(["--demo", dir]).reason, "no_ready_creator_to_verify");
  fs.unlinkSync(key);
  assert.equal(run(["--demo", dir]).reason, "missing_or_invalid_key");
  assert(!fs.existsSync(key));
});

test("refuses public paths, symlinks and even empty or dangling sidecars", async () => {
  const { dir, file, key } = await fixture();
  for (const path of [file, key, dir]) {
    const perm = fs.statSync(path).mode & 0o777;
    fs.chmodSync(path, perm | 0o004);
    run(["--demo", dir]);
    fs.chmodSync(path, perm);
    fs.renameSync(path, path + ".original");
    fs.symlinkSync(path + ".original", path);
    run(["--demo", dir]);
    fs.unlinkSync(path);
    fs.renameSync(path + ".original", path);
  }
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (suffix === "-shm") fs.symlinkSync(file + ".absent", file + suffix);
    else fs.writeFileSync(file + suffix, "");
    assert.equal(run(["--demo", dir]).reason, "standalone_backup_required");
    fs.unlinkSync(file + suffix);
  }
});

test("rejects truncated or incomplete databases and damaged encrypted records without printing raw errors", async () => {
  const { dir, file } = await fixture();
  const before = fs.readFileSync(file);
  for (const sql of ["DROP TABLE build_limits", "UPDATE customer_creators SET encrypted='redaction-canary'"]) {
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
    run(["--demo", dir]);
    fs.writeFileSync(file, before);
  }
  const db = new DatabaseSync(file);
  try {
    const parts = db.prepare("SELECT encrypted FROM customer_creators").get().encrypted.split(".");
    parts[2] = parts[2].slice(0, 16);
    db.prepare("UPDATE customer_creators SET encrypted=?").run(parts.join("."));
  } finally { db.close(); }
  assert.equal(run(["--demo", dir]).reason, "creator_authentication_failed");
  fs.writeFileSync(file, before);
  fs.truncateSync(file, before.length - 100);
  run(["--demo", dir]);
});
