#!/usr/bin/env node
// Offline only. Never instantiate CustomerStore, which can create keys, migrate
// the schema and switch journal modes. Never print input, SQL or exception text.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

let failure = "usage: check-restore.mjs (--demo|--live) /absolute/private/restore-directory";
function check(ok) { if (!ok) throw new Error(); }
function privatePath(path, directory = false) {
  const stat = lstatSync(path);
  check(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1);
  check(stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
  return stat;
}
function standalone(path) {
  failure = "standalone_backup_required";
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    check(!lstatSync(path + suffix, { throwIfNoEntry: false }));
  }
  failure = "missing_or_unsafe_database";
  return privatePath(path);
}

// Node accepts shortened GCM tags and noncanonical base64. Verify the full
// envelope that CustomerStore writes before attempting authenticated decryption.
function checkEnvelope(value) {
  const parts = value.split(".");
  check(parts.length === 4 && parts[0] === "v1" &&
    parts.slice(1).every(s => s && Buffer.from(s, "base64").toString("base64") === s));
  check(Buffer.byteLength(parts[1], "base64") === 12 && Buffer.byteLength(parts[2], "base64") === 16);
  return Buffer.byteLength(parts[3], "base64");
}
const uuid = s => typeof s === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);
const positive = n => Number.isSafeInteger(n) && n > 0;
const digest = s => createHash("sha256").update(s).digest("hex");

// Older installations have no saved quizzes. A withdrawn template or a
// paused creator must not make their otherwise valid backup unrestorable.
function verifyQuizDrafts(db, { tables, version, key, rules }) {
  if (!tables.has("customer_quiz_drafts")) {
    check(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_quiz_drafts' COLLATE NOCASE").get());
    return;
  }
  check(version === 1);
  const columns = db.prepare("SELECT * FROM pragma_table_info('customer_quiz_drafts') ORDER BY cid").all();
  check(columns.map(c => c.name).join(",") === "user_id,revision,encrypted" &&
    columns.every((c,i) => c.type === "TEXT" && c.notnull && c.pk === Number(i === 0)));
  const fk = db.prepare("SELECT * FROM pragma_foreign_key_list('customer_quiz_drafts')").all();
  check(fk.length === 1 && fk[0].from === "user_id" && fk[0].table === "customers" && fk[0].to === "id" && fk[0].on_delete === "CASCADE");
  for (const {user_id,revision,encrypted} of db.prepare("SELECT user_id,revision,encrypted FROM customer_quiz_drafts").iterate()) {
    check(uuid(user_id) && uuid(revision) && encrypted.length <= 8192 && checkEnvelope(encrypted) > 0);
    const draft = rules.decryptCustomerRecord(key, encrypted, JSON.stringify(["quiz-draft-v1",user_id,revision]));
    check(uuid(draft.id) && positive(draft.version) && ["question","business","color"].every(
      name => typeof draft[name] === "string" && draft[name].trim()));
    // Only an unfinished default destination may be explicitly empty.
    check(typeof draft.destination === "string" && (draft.destination === "" || draft.destination.trim()));
    check(draft.routes === undefined || (Array.isArray(draft.routes) && draft.routes.length >= 2 && draft.routes.length <= 5 &&
      draft.routes.every(r => r === null || (typeof r.cta === "string" && typeof r.destination === "string" && r.destination.trim()))));
  }
}

function verifyOperationReceipts(db, { mode, version, tables, key, rules, bindings }) {
  const locks = new Map(), protectedOwners = new Set(), heldOwners = new Set(), keys = new Set();
  const marked = token => typeof token === "string" && token.startsWith("receipt-");
  for (const {user_id, kind, token} of db.prepare("SELECT user_id,kind,token FROM customer_operations").iterate()) {
    if (marked(token)) check(kind === "app-write" && token.startsWith("receipt-v1:"));
    if (kind !== "app-write") continue;
    check(!locks.has(user_id));
    locks.set(user_id,token);
  }
  const declined = tables.has("declined_builds") &&
    db.prepare("SELECT 1 FROM declined_builds WHERE user_id=? AND request_hash=?");
  for (const {user_id, id, data} of db.prepare("SELECT user_id,id,data FROM customer_apps").iterate()) {
    const app = JSON.parse(data);
    const { receipt, operationToken, priorConfirmed: prior } = app;
    const protectedHold = Object.hasOwn(app, "receipt") || marked(operationToken);
    // A legacy deployment never kept a rollback snapshot. Receipt-bearing
    // operations cannot be nested inside a previous version of this app.
    check(!prior?.receipt && !marked(prior?.operationToken) && prior?.draftRevision === undefined);
    // A later save or discard can legitimately change the stored revision
    // while this first submission is still awaiting its receipt.
    if (app.draftRevision !== undefined) {
      check(tables.has("customer_quiz_drafts") && uuid(app.draftRevision) && uuid(app.campaign?.id) &&
        positive(app.campaign.version) && app.userId === user_id && app.id === id && !prior && app.appId === "" &&
        ["pending","unknown"].includes(app.submissionState) && operationToken && locks.get(user_id) === operationToken);
    }
    if (app.deployState === "queued" && prior) check(protectedHold);
    if (protectedHold || operationToken || ["pending","unknown"].includes(app.submissionState) ||
        (app.deployState === "queued" && !app.deploymentId)) {
      check(!protectedOwners.has(user_id) && !(protectedHold && heldOwners.has(user_id)));
      heldOwners.add(user_id);
    }
    if (!protectedHold) continue;
    protectedOwners.add(user_id);
    // The store compares the exact serialized row when resolving an operation.
    check(mode === "live" && version === 1 && JSON.stringify(app) === data && app.simulated === false);
    check(app.id === id && app.userId === user_id && id && locks.get(user_id) === operationToken);
    check(uuid(operationToken) || (marked(operationToken) && uuid(operationToken.slice("receipt-v1:".length))));
    check(receipt && ["build","edit","deploy"].includes(receipt.kind));
    const binding = bindings.get(user_id);
    check(binding && binding.id === receipt.bindingId && binding.teamId === receipt.teamId);
    check(typeof receipt.payloadSha256 === "string" && /^[a-f0-9]{64}$/.test(receipt.payloadSha256));
    check(typeof receipt.day === "string" && /^\d{4}-\d\d-\d\d$/.test(receipt.day) &&
      new Date(receipt.day).toISOString().slice(0,10) === receipt.day);
    const scope = rules.operationReceiptScope(user_id,id,operationToken,receipt,receipt.day);
    // A JSON-encoded UUID is 36 ASCII bytes plus its surrounding quotes.
    check(checkEnvelope(receipt.encryptedKey) === 38);
    const ref = rules.decryptCustomerRecord(key, receipt.encryptedKey, scope);
    check(uuid(ref) && ref !== id && ref !== app.requestId && ref !== prior?.requestId &&
      ref !== operationToken.slice(-36) && !keys.has(digest(ref)));
    keys.add(digest(ref));

    // The journal check below the schema gate already verifies the owner and
    // app for each reference. A declined operation cannot also be pending.
    for (const requestId of [app.requestId,prior?.requestId]) {
      if (requestId !== undefined) check(uuid(requestId) && !(declined && declined.get(user_id,digest(requestId))));
    }
    if (receipt.kind === "build") {
      check(!prior && app.appId === "");
      check(db.prepare("SELECT count(*) AS n FROM customer_build_requests WHERE user_id=? AND app_id=?")
        .get(user_id,id).n === (app.requestId ? 1 : 0));
    } else {
      check(prior && prior.userId === user_id && prior.id === id && prior.simulated === false &&
        prior.appId === app.appId && typeof app.appId === "string" && app.appId.length > 0 &&
        typeof prior.jobId === "string" && prior.jobId.length > 0 && !prior.operationToken && !prior.priorConfirmed &&
        (prior.submissionState ?? "confirmed") === "confirmed" && ["idle","published"].includes(prior.deployState));
      if (prior.status) check(prior.status.app_id === prior.appId && prior.status.job_id === prior.jobId &&
        !["queued","processing"].includes(prior.status.status));
    }
    check(app.deploymentId === undefined && app.publishedUrl === null);
    if (receipt.kind === "deploy") {
      check(prior.deployState === "idle" && prior.status?.status === "completed" && app.deployState === "queued" &&
        app.submissionState === prior.submissionState && app.jobId === prior.jobId && app.requestId === prior.requestId &&
        app.status?.app_id === app.appId && app.status.job_id === app.jobId && app.status.status === "completed");
    } else {
      check(["pending","unknown"].includes(app.submissionState) && app.jobId === null &&
        app.deployState === "idle" && app.status === null && (!app.requestId || app.requestId !== prior?.requestId));
      check(positive(db.prepare("SELECT builds FROM build_limits WHERE user_id=? AND day=?").get(user_id,receipt.day)?.builds));
    }
  }
  // The independently marked lock also catches a missing app or stripped
  // receipt. Older manual holds lack this marker and have no key to verify.
  for (const [owner, token] of locks) if (marked(token)) check(protectedOwners.has(owner));
  return keys.size;
}

async function verify() {
  const [flag, dir] = process.argv.slice(2);
  check(process.argv.length === 4 && ["--demo", "--live"].includes(flag) && isAbsolute(dir));
  const mode = flag.slice(2);
  failure = "missing_or_unsafe_directory";
  check(realpathSync(dir) === resolve(dir));
  privatePath(dir, true);
  const path = join(dir, `customers-${mode}.sqlite`);
  const before = standalone(path);

  failure = "runtime_or_dependencies_unavailable";
  const { DatabaseSync } = await import("node:sqlite");
  const { loadCustomerRules } = await import("./load-pilot-rules.mjs");
  const rules = loadCustomerRules({});
  const { parseCustomerEncryptionKey, decryptCustomerRecord, requiredCustomerTables } = rules;
  failure = "missing_or_invalid_key";
  const configured = process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
  let key;
  if (configured !== undefined) key = parseCustomerEncryptionKey(configured);
  else {
    check(mode === "demo");
    const file = join(dir, "demo-encryption-key");
    check(privatePath(file).size === 32);
    key = readFileSync(file);
  }

  failure = "invalid_or_incomplete_backup";
  // readOnly alone may create WAL and shared-memory files on opening a backup.
  const db = new DatabaseSync(pathToFileURL(path).href + "?mode=ro&immutable=1", { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY");
    const number = (sql, ...params) => Number(Object.values(db.prepare(sql).get(...params))[0]);
    check(number("PRAGMA page_count") * number("PRAGMA page_size") === before.size);
    check(db.prepare("PRAGMA integrity_check(1)").get().integrity_check === "ok");
    check(!db.prepare("PRAGMA foreign_key_check").get());
    check(number("SELECT count(*) FROM operator_settings WHERE singleton=1") === 1);
    const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'").all().map(row => row.name));
    for (const table of requiredCustomerTables) check(tables.has(table));
    // A backup without the original request index could permit a second
    // dispatch. Legacy backups have neither a version nor build references.
    const version = number("PRAGMA user_version");
    if (version === 0) {
      check(!tables.has("customer_build_requests"));
      check(!number("SELECT EXISTS (SELECT 1 FROM customer_apps WHERE json_extract(data,'$.requestId') IS NOT NULL)"));
    } else {
      check(version === 1 && tables.has("customer_build_requests"));
      const pk = db.prepare("SELECT name FROM pragma_table_info('customer_build_requests') WHERE pk>0 ORDER BY pk").all();
      check(pk.map(row => row.name).join(",") === "user_id,request_id");
      for (const field of ["$.requestId", "$.priorConfirmed.requestId"]) {
        check(!number(`SELECT EXISTS (SELECT 1 FROM customer_apps a
          WHERE json_extract(a.data,?) IS NOT NULL AND NOT EXISTS
          (SELECT 1 FROM customer_build_requests r WHERE r.user_id=a.user_id AND r.app_id=a.id
            AND r.request_id=json_extract(a.data,?)))`, field, field));
      }
    }
    failure = "customer_mode_mismatch";
    check(!number("SELECT count(*) FROM customers WHERE mode IS NOT ?", mode));

    failure = "creator_authentication_failed";
    let verifiedCreators = 0, pendingRenewals = 0;
    const bindings = new Map();
    for (const { user_id, encrypted, state, external_creator_id } of db.prepare(
      "SELECT user_id,encrypted,state,external_creator_id FROM customer_creators LEFT JOIN customers ON customers.id=user_id WHERE state='ready' OR encrypted IS NOT NULL").iterate()) {
      checkEnvelope(encrypted);
      const record = decryptCustomerRecord(key, encrypted, `creator:${user_id}`);
      // A lost key-renewal response can leave a verified binding and hold
      // without a usable key. Keep that creator in recovery, never count
      // them as ready or require a replacement credential during restore.
      if (state === "ready" || state === "recovery_required") {
        const b = record.binding;
        if (positive(b?.id) && positive(b.keyId) && positive(b.teamId) && b.teamId === record.provisioned?.team?.id &&
            b.externalId && b.externalId === external_creator_id) {
          bindings.set(user_id,{id:b.id,teamId:b.teamId});
        }
      }
      if (state === "ready") {
        check(typeof record.key === "string" && record.key.length && record.provisioned?.team?.id);
        if (record.renewalStarted) pendingRenewals++;
        verifiedCreators++;
      }
    }
    failure = "no_ready_creator_to_verify";
    check(verifiedCreators > 0);
    failure = "quiz_draft_invalid";
    verifyQuizDrafts(db, { tables, version, key, rules });
    failure = "operation_receipt_invalid";
    const verifiedOperationReceipts = verifyOperationReceipts(db, { mode, version, tables, key, rules, bindings });
    failure = "invalid_or_incomplete_backup";
    const now = Date.now();
    const counts = {
      verifiedCreators, pendingRenewals, verifiedOperationReceipts,
      activeSessions: number("SELECT count(*) FROM customer_sessions WHERE expires_at>?", now),
      pendingLogins: number("SELECT count(*) FROM oidc_attempts WHERE expires_at>?", now),
      renewalGrants: number("SELECT count(*) FROM renewal_grants WHERE expires_at>?", now),
      pausedCreators: number("SELECT count(*) FROM paused_creators"),
      agencyTemplates: number("SELECT count(*) FROM operator_templates"),
      writeLocks: number("SELECT count(*) FROM customer_operations"),
      unsettledCreators: number("SELECT count(*) FROM customer_creators WHERE state IN ('provisioning','recovery_required')"),
      unsettledApps: number(`SELECT count(*) FROM customer_apps WHERE
        json_extract(data,'$.submissionState') IN ('pending','unknown') OR json_extract(data,'$.deployState')='queued'`),
      activePurchases: number("SELECT count(*) FROM customer_purchases WHERE active=1"),
    };
    const after = standalone(path);
    failure = "backup_changed_during_check";
    check(before.ino === after.ino && before.size === after.size && before.ctimeMs === after.ctimeMs);
    return { verified: true, mode, counts };
  } finally { db.close(); }
}

try {
  console.log(JSON.stringify(await verify()));
} catch {
  console.log(JSON.stringify({ verified: false, reason: failure }));
  process.exitCode = 1;
}
