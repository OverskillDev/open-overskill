// Offline only. No listener, environment files, OIDC discovery or provider calls.
// Treat the signed backup as confidential data. Its MAC is not disk encryption.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readdirSync,
  readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const dbName = "customers-live.sqlite";
const sealName = "backup.json";
const pending = ".preparing";
const checker = fileURLToPath(new URL("./check-restore.mjs", import.meta.url));
function requireValid(ok) {
  if (!ok) throw new Error("Invalid hosted snapshot");
}
function privateEntry(path, directory = false) {
  const stat = lstatSync(path);
  requireValid(realpathSync(path) === path && stat.uid === process.getuid());
  requireValid(directory
    ? stat.isDirectory() && (stat.mode & 0o777) === 0o700
    : stat.isFile() && stat.nlink === 1 && (stat.mode & 0o777) === 0o600);
  return stat;
}
function outside(path, parent) {
  return path !== parent && !path.startsWith(parent + "/");
}
function checkOffline(directory) {
  const result = spawnSync(process.execPath, [checker, "--live", directory], {
    encoding: "utf8", timeout: 120000,
    env: { OPEN_OVERSKILL_ENCRYPTION_KEY: process.env.OPEN_OVERSKILL_ENCRYPTION_KEY },
  });
  requireValid(result.status === 0);
  const { verified, mode, counts } = JSON.parse(result.stdout);
  requireValid(verified === true && mode === "live" && counts.verifiedCreators > 0 &&
    Object.values(counts).every(n => Number.isSafeInteger(n) && n >= 0));
  return counts;
}
async function digest(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}
// Sign the exact archive and installation, including the administrator.
// No identity or key material is stored in the manifest.
function seal(config, createdAt, sha256) {
  const key = Buffer.from(process.env.OPEN_OVERSKILL_ENCRYPTION_KEY, "base64");
  const mac = createHmac("sha256", key).update(JSON.stringify([
    "open-overskill/backup/v1", config.origin.origin, config.team, config.issuerValue,
    config.clientId, process.env.OPEN_OVERSKILL_ADMIN_SUBJECT, createdAt, sha256,
  ])).digest("hex");
  return Buffer.from(JSON.stringify({version:1, createdAt, sha256, mac}) + "\n");
}

// Transform only the private copy. The runtime signature and session
// invalidation are committed together, never in separate recovery steps.
function switchVolume(file, config, restoring) {
  const db = new DatabaseSync(pathToFileURL(file).href + "?mode=rw");
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
    requireValid(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' LIMIT 1").get());
    requireValid(db.prepare("SELECT 1 FROM operator_installation WHERE singleton=1 AND team=? AND issuer=?")
      .get(config.team, config.issuerValue));
    requireValid(!db.prepare("SELECT 1 FROM customers WHERE mode IS NOT 'live' OR issuer IS NOT ? LIMIT 1")
      .get(config.issuerValue));
    const [from, to] = restoring ? [config.archive, config.runtime] : [config.runtime, config.archive];
    requireValid(db.prepare("UPDATE hosted_volume SET signature=? WHERE singleton=1 AND signature=?")
      .run(to, from).changes === 1);
    // A valid backup can predate an owner's revocation. Keep the invitation
    // history, but reopen no client access on a restored managed installation.
    if (restoring && config.managedAdmin) {
      db.exec("UPDATE client_invitations SET grant_id=NULL; UPDATE operator_settings SET revision=revision+1 WHERE singleton=1");
      requireValid(!db.prepare("SELECT 1 FROM client_invitations WHERE grant_id IS NOT NULL LIMIT 1").get());
    }
    // A signed copy can predate a real payment or build. Close both gates
    // permanently on the restored copy, even after a fresh invitation.
    let addedLocks = 0;
    if (restoring && config.supervised) {
      const admin = db.prepare("SELECT id FROM customers WHERE issuer=? AND subject=? AND mode='live' AND email_verified=1")
        .get(config.issuerValue, config.managedAdmin);
      requireValid(admin);
      addedLocks = db.prepare("INSERT INTO customer_operations(user_id,kind,token,created_at) VALUES(?,'supervised-restored-v1',?,?) ON CONFLICT(user_id,kind) DO NOTHING")
        .run(admin.id, randomUUID(), new Date().toISOString()).changes;
      requireValid(db.prepare("SELECT 1 FROM customer_operations WHERE kind='supervised-restored-v1' AND user_id=?").get(admin.id));
    }
    const removed = {};
    if (restoring) for (const table of ["renewal_grants", "oidc_attempts", "customer_sessions"]) {
      removed[table] = db.prepare("DELETE FROM " + table).run().changes;
      requireValid(!db.prepare("SELECT 1 FROM " + table + " LIMIT 1").get());
    }
    db.exec("COMMIT");
    return {removed, addedLocks};
  } finally { db.close(); }
}

function readArchive(source) {
  const manifest = join(source, sealName);
  requireValid(readdirSync(source).sort().join(",") === [sealName, dbName].join(","));
  requireValid(privateEntry(manifest).size <= 1024);
  const bytes = readFileSync(manifest);
  const { createdAt } = JSON.parse(bytes.toString("utf8"));
  requireValid(new Date(createdAt).toISOString() === createdAt);
  const input = join(source, dbName);
  return { input, stat:privateEntry(input), bytes, createdAt };
}
async function authenticate(file, config, { createdAt, bytes }) {
  const sha256 = await digest(file);
  const expected = seal(config, createdAt, sha256);
  requireValid(expected.length === bytes.length && timingSafeEqual(expected, bytes));
  return sha256;
}

const uuid = value => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

// Match one request from a confidential archive. No store initialization,
// credential decryption, provider calls or writes, including SQLite sidecars.
async function traceArchive(source, config, operation, customer, key) {
  let refs = "";
  for await (const chunk of process.stdin) {
    refs += chunk.toString("utf8");
    requireValid(refs.length <= (operation ? 84 : 76));
  }
  const [account, reference, ...extra] = refs.replace(/\r?\n$/, "").split(/\r?\n/);
  requireValid(uuid(account) && uuid(reference));
  requireValid(operation ? extra.length === 1 && ["build","edit","deploy"].includes(extra[0]) : !extra.length);
  const archive = readArchive(source);
  const { input, stat, createdAt } = archive;
  await authenticate(input, config, archive);
  const db = new DatabaseSync(pathToFileURL(input).href + "?mode=ro&immutable=1", {readOnly:true});
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY");
    requireValid(db.prepare("SELECT 1 FROM hosted_volume WHERE singleton=1 AND signature=?").get(config.archive));
    requireValid(db.prepare("SELECT 1 FROM operator_installation WHERE singleton=1 AND team=? AND issuer=?")
      .get(config.team, config.issuerValue));
    const result = operation
      ? { ...traceOperation(db, config, account, reference, extra[0], customer, key), snapshotAt:createdAt }
      : tracePurchase(db, config, account, reference, createdAt);
    const after = privateEntry(input);
    requireValid(["dev","ino","size","ctimeMs"].every(field => stat[field] === after[field]));
    return result;
  } finally { db.close(); }
}

// The archive was checked against the creator bindings before signing. Open
// only the exact held action key. Never use the browser's last build request
// as a substitute, since a publication can share that older request ID.
function traceOperation(db, config, account, appRef, kind, customer, key) {
  const row = db.prepare(`SELECT a.data,o.token FROM customer_apps a
    JOIN customers c ON c.id=a.user_id JOIN customer_creators w ON w.user_id=c.id
    JOIN customer_operations o ON o.user_id=c.id AND o.kind='app-write'
    WHERE a.user_id=? AND a.id=? AND c.mode='live' AND c.issuer=? AND c.email_verified=1 AND c.subject<>?`)
    .get(account, appRef, config.issuerValue, process.env.OPEN_OVERSKILL_ADMIN_SUBJECT);
  requireValid(row);
  const app = JSON.parse(row.data);
  const { receipt, operationToken, priorConfirmed: prior } = app;
  requireValid(app.id === appRef && app.userId === account && app.simulated === false &&
    operationToken === row.token && receipt?.kind === kind && app.deploymentId === undefined);
  if (kind === "deploy") {
    requireValid(app.deployState === "queued" && prior?.id === appRef && prior.appId === app.appId &&
      prior.userId === account && prior.jobId === app.jobId && prior.status?.status === "completed");
  } else {
    requireValid(["pending","unknown"].includes(app.submissionState) && app.jobId === null &&
      (kind === "build" ? !prior && app.appId === "" :
        prior?.id === appRef && prior.userId === account && prior.appId === app.appId));
  }
  const parts = receipt.encryptedKey.split(".");
  // Require the full GCM tag and canonical envelope for one JSON-encoded UUID.
  requireValid(parts.length === 4 && parts[0] === "v1" && [12,16,38].every((n,i) => {
    const bytes = Buffer.from(parts[i+1], "base64");
    return bytes.length === n && bytes.toString("base64") === parts[i+1];
  }));
  const scope = customer.operationReceiptScope(account, appRef, operationToken, receipt, receipt.day);
  const ref = customer.decryptCustomerRecord(key, receipt.encryptedKey, scope);
  requireValid(uuid(ref));
  return {kind, correlationSha256:createHash("sha256").update(ref.toLowerCase()).digest("hex")};
}

function tracePurchase(db, config, account, request, createdAt) {
  const row = db.prepare(`SELECT p.created_at,p.data FROM customer_purchases p
    JOIN customers c ON c.id=p.user_id JOIN customer_creators w ON w.user_id=c.id
    WHERE p.user_id=? AND p.id=? AND c.mode='live' AND c.issuer=? AND c.email_verified=1 AND c.subject<>?`)
    .get(account, request, config.issuerValue, process.env.OPEN_OVERSKILL_ADMIN_SUBJECT);
  requireValid(row);
  const p = JSON.parse(row.data);
  requireValid(p.id === request && p.userId === account && row.created_at === p.createdAt &&
    new Date(p.createdAt).toISOString() === p.createdAt && p.createdAt <= createdAt &&
    Number.isSafeInteger(p.credits) && p.credits > 0 && Number.isSafeInteger(p.priceCents) &&
    p.priceCents > 0 && p.currency === "USD" && uuid(p.idempotencyKey));
  const quote = {snapshotAt:createdAt, requestedAt:p.createdAt, credits:p.credits, priceCents:p.priceCents, currency:p.currency};
  if (p.coreId !== undefined) {
    requireValid(uuid(p.coreId) && [account, request, p.idempotencyKey].every(v => v.toLowerCase() !== p.coreId.toLowerCase()));
    return {...quote, receiptId:p.coreId};
  }
  // Core records the lowercase key digest scoped to the creator binding.
  // This cannot be used as an API credential or proof of a charge.
  return {...quote, correlationSha256:createHash("sha256").update(p.idempotencyKey.toLowerCase()).digest("hex")};
}

async function restore(source, target, config) {
  const archive = readArchive(source);
  const { input, createdAt } = archive;
  const file = join(target, dbName);
  copyFileSync(input, file, constants.COPYFILE_EXCL);
  privateEntry(file);
  // Authenticate the actual copy before opening it, and never open the original.
  const sha256 = await authenticate(file, config, archive);
  const before = checkOffline(target);
  const {removed, addedLocks} = switchVolume(file, config, true);
  const counts = checkOffline(target);
  for (const [name, n] of Object.entries(before)) {
    const revoked = ["activeSessions","pendingLogins","renewalGrants"].includes(name);
    requireValid(counts[name] === (revoked ? 0 : name === "writeLocks" ? n + addedLocks : n));
  }
  return {createdAt, sha256, removed, counts};
}

async function snapshot(source, target, config, CustomerStore) {
  const file = join(target, dbName);
  const store = new CustomerStore(source, "live");
  try {
    await store.backupHosted(file);
    privateEntry(file);
    switchVolume(file, config, false);
    const counts = checkOffline(target);
    const createdAt = new Date().toISOString();
    const sha256 = await digest(file);
    writeFileSync(join(target, sealName), seal(config, createdAt, sha256),
      {flag:"wx", mode:0o600, flush:true});
    return {createdAt, sha256, counts};
  } finally { store.close(); }
}

export async function hostedSnapshot(command, archive, volume, root, hosted, CustomerStore, customer) {
  const key = customer.parseCustomerEncryptionKey(process.env.OPEN_OVERSKILL_ENCRYPTION_KEY);
  // The explicit one-way upgrade accepts only archives created before the
  // installation slug was pinned. Every restored volume pins the current slug.
  const upgrade = command === "upgrade-attribution";
  requireValid(!upgrade || !hosted.supervised);
  const config = { ...hosted, runtime:customer.hostedVolumeSignature(key, hosted),
    archive:customer.hostedVolumeSignature(key, hosted, true, upgrade) };
  const [source, target] = command === "backup" ? [volume, archive] : [archive, volume];
  for (const path of [source, target]) {
    requireValid(isAbsolute(path) && resolve(path) === path && outside(path, root));
  }
  requireValid(outside(target, source) && outside(source, target));
  privateEntry(source, true);
  if (command === "trace-purchase" || command === "trace-operation") {
    return traceArchive(source, config, command === "trace-operation", customer, key);
  }
  requireValid(command === "backup" || command === "restore" || upgrade);
  privateEntry(dirname(target), true);
  // Refuse to replace even an empty directory. An interrupted copy stays
  // quarantined. No startup may consume the archive or incomplete output.
  mkdirSync(target, {mode:0o700});
  const owned = privateEntry(target, true);
  const guard = join(target, pending);
  writeFileSync(guard, "", {flag:"wx", mode:0o600, flush:true});
  try {
    const result = command === "backup" ? await snapshot(source, target, config, CustomerStore)
      : await restore(source, target, config);
    unlinkSync(guard);
    return result;
  } catch (error) {
    // Only clean up the new directory we created. Keep the marker if cleanup
    // fails, and leave all inputs untouched.
    const current = privateEntry(target, true);
    if (owned.dev === current.dev && owned.ino === current.ino) {
      for (const name of [dbName + "-wal", dbName + "-shm", dbName + "-journal", dbName, sealName, pending]) {
        const path = join(target, name);
        if (lstatSync(path, {throwIfNoEntry:false})) unlinkSync(path);
      }
      rmdirSync(target);
    }
    throw error;
  }
}
