#!/usr/bin/env node
// Offline only. Never instantiate CustomerStore, which can create keys, migrate
// the schema and switch journal modes. Never print input, SQL or exception text.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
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
  const { parseCustomerEncryptionKey, decryptCustomerRecord } = loadCustomerRules({});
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
    for (const table of ["customers", "operator_installation", "operator_settings", "operator_changes",
      "paused_creators", "build_limits", "customer_sessions", "renewal_grants", "oidc_attempts",
      "customer_creators", "customer_apps", "customer_operations", "customer_purchases"]) check(tables.has(table));
    failure = "customer_mode_mismatch";
    check(!number("SELECT count(*) FROM customers WHERE mode IS NOT ?", mode));

    failure = "creator_authentication_failed";
    let verifiedCreators = 0, pendingRenewals = 0;
    for (const { user_id, encrypted, state } of db.prepare("SELECT user_id,encrypted,state FROM customer_creators WHERE state='ready' OR encrypted IS NOT NULL").iterate()) {
      // The store writes canonical base64, a 12-byte IV and a full 16-byte tag.
      // Reject torn envelopes even when a decoder accepts shortened inputs.
      const parts = encrypted.split(".");
      check(parts.length === 4 && parts.slice(1).every(value => Buffer.from(value, "base64").toString("base64") === value));
      check(Buffer.byteLength(parts[1], "base64") === 12 && Buffer.byteLength(parts[2], "base64") === 16);
      const record = decryptCustomerRecord(key, encrypted, `creator:${user_id}`);
      if (state === "ready") {
        check(typeof record.key === "string" && record.key.length && record.provisioned?.team?.id);
        if (record.renewalStarted) pendingRenewals++;
        verifiedCreators++;
      }
    }
    failure = "no_ready_creator_to_verify";
    check(verifiedCreators > 0);
    failure = "invalid_or_incomplete_backup";
    const now = Date.now();
    const counts = {
      verifiedCreators, pendingRenewals,
      activeSessions: number("SELECT count(*) FROM customer_sessions WHERE expires_at>?", now),
      pendingLogins: number("SELECT count(*) FROM oidc_attempts WHERE expires_at>?", now),
      renewalGrants: number("SELECT count(*) FROM renewal_grants WHERE expires_at>?", now),
      pausedCreators: number("SELECT count(*) FROM paused_creators"),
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
