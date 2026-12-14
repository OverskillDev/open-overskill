// Server-only persistence for a single Node instance on private persistent disk.
// There is intentionally no local credit balance or financial ledger here.
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { Settings, Member } from "./white-label";
import { PilotError } from "./pilot-security";
import type { ChatMessage, StatusResponse } from "./types";
import { parseCustomerEncryptionKey } from "./customer-configuration";

export interface CustomerRecord {
  id: string; issuer: string; subject: string; externalCreatorId: string;
  email?: string; emailVerified: boolean; name: string; mode: "demo" | "live"; createdAt: string;
}
export interface CreatorBinding { id: number; keyId: number; externalId: string; teamId: number; expiresAt?: string | null }
export type CreatorState = "unprovisioned" | "provisioning" | "ready" | "recovery_required" | "failed";
export interface CustomerCreator { state: CreatorState; key?: string; binding?: CreatorBinding; provisioned?: Record<string, unknown>; updatedAt: string; renewalStarted?:number }
export interface CustomerApp {
  id: string; userId: string; appId: string; jobId: string | null; name: string; prompt: string;
  status: StatusResponse | null; messages: ChatMessage[]; publishedUrl: string | null;
  deployState: "idle" | "queued" | "demo" | "published";
  createdAt: string; updatedAt: string; simulated: boolean;
  demoExample?: { id: string; edited: boolean };
  submissionState?: "confirmed" | "unknown" | "pending"; operationToken?: string;
  deployIssue?: string; deploymentRequestedAt?: string; deploymentId?: number;
}
export interface OidcAttempt { admin?: boolean; renewal?: {userId:string; sessionHash:string; keyId:number}; state: string; browserHash: string; verifier: string; nonce: string; issuer: string; expiresAt: number }
export interface CustomerSession { userId: string; expiresAt: number }
export interface CustomerPurchase {
  id: string; userId: string; packId: string; idempotencyKey: string; coreId?: string;
  checkoutState: "submitting" | "open" | "unknown" | "resolved" | "rejected";
  purchaseStatus: string | null; credits: number | null; priceCents: number | null;
  currency: "USD"; checkoutUrl: string | null; creditsGranted: boolean;
  readAvailable?: boolean;
  createdAt: string; updatedAt: string;
}
export const hashCustomerToken = (value: string) => createHash("sha256").update(value).digest("hex");

type Row = Record<string, unknown>;
const isoNow = () => new Date().toISOString();
function noSymlink(path: string) {
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error("Customer storage cannot use symlinks.");
}
function encryptionKey(directory: string, live: boolean): Buffer {
  const configured = process.env.OPEN_OVERSKILL_ENCRYPTION_KEY;
  if (configured) return parseCustomerEncryptionKey(configured);
  if (live) throw new Error("Live customer storage requires OPEN_OVERSKILL_ENCRYPTION_KEY.");
  const file = join(directory, "demo-encryption-key");
  noSymlink(file);
  if (!existsSync(file)) {
    try { writeFileSync(file, randomBytes(32), { mode: 0o600, flag: "wx" }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  if ((lstatSync(file).mode & 0o077) !== 0) throw new Error("Demo encryption key must be private (mode 0600).");
  const key = readFileSync(file);
  if (key.length !== 32) throw new Error("Invalid demo encryption key.");
  return key;
}

export class CustomerStore {
  private db: DatabaseSync;
  private key: Buffer;
  constructor(public readonly directory: string, public readonly mode: "demo" | "live") {
    if (typeof window !== "undefined") throw new Error("Customer storage is server-only.");
    if (!isAbsolute(directory)) throw new Error("Customer storage directory must be absolute.");
    noSymlink(directory);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if ((lstatSync(directory).mode & 0o077) !== 0) throw new Error("Customer storage directory must be private (mode 0700).");
    this.key = encryptionKey(directory, mode === "live");
    const file = join(directory, `customers-${mode}.sqlite`);
    noSymlink(file);
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
        external_creator_id TEXT NOT NULL UNIQUE, email TEXT, email_verified INTEGER NOT NULL,
        name TEXT NOT NULL, mode TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE(issuer, subject)
      );
      CREATE TABLE IF NOT EXISTS operator_installation (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), team TEXT NOT NULL, issuer TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS operator_settings (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, data TEXT
      );
      INSERT OR IGNORE INTO operator_settings VALUES(1,0,NULL);
      CREATE TABLE IF NOT EXISTS operator_changes (
        id INTEGER PRIMARY KEY, actor TEXT NOT NULL REFERENCES customers(id), action TEXT NOT NULL,
        target TEXT REFERENCES customers(id), at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS paused_creators (user_id TEXT PRIMARY KEY REFERENCES customers(id));
      CREATE TABLE IF NOT EXISTS build_limits (
        user_id TEXT NOT NULL REFERENCES customers(id), day TEXT NOT NULL, builds INTEGER NOT NULL,
        PRIMARY KEY(user_id,day)
      );
      CREATE TABLE IF NOT EXISTS customer_sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES customers(id), expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS renewal_grants (
        token_hash TEXT PRIMARY KEY REFERENCES customer_sessions(token_hash) ON DELETE CASCADE,
        key_id INTEGER NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oidc_attempts (
        state_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, encrypted TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS customer_creators (
        user_id TEXT PRIMARY KEY REFERENCES customers(id), state TEXT NOT NULL,
        encrypted TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS customer_apps (
        user_id TEXT NOT NULL REFERENCES customers(id), id TEXT NOT NULL, data TEXT NOT NULL,
        updated_at TEXT NOT NULL, PRIMARY KEY(user_id, id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS customer_apps_backend_identity
        ON customer_apps(json_extract(data, '$.appId')) WHERE json_extract(data, '$.appId') != '';
      CREATE TABLE IF NOT EXISTS customer_operations (
        user_id TEXT NOT NULL REFERENCES customers(id), kind TEXT NOT NULL, token TEXT NOT NULL,
        created_at TEXT NOT NULL, PRIMARY KEY(user_id, kind)
      );
      CREATE TABLE IF NOT EXISTS customer_purchases (
        user_id TEXT NOT NULL REFERENCES customers(id), id TEXT NOT NULL, active INTEGER NOT NULL,
        data TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(user_id, id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS customer_purchase_active ON customer_purchases(user_id) WHERE active=1;`);
  }
  // Never let a different operator inherit another installation’s customers.
  checkInstallation(team: string, issuer: string, bind = false) {
    if (bind) this.db.prepare("INSERT OR IGNORE INTO operator_installation VALUES(1,?,?)").run(team,issuer);
    const row = this.db.prepare("SELECT team,issuer FROM operator_installation WHERE singleton=1").get();
    if (row && (row.team !== team || row.issuer !== issuer)) throw new PilotError(503,"operator_installation_changed","This storage belongs to another operator or issuer. Check your installation settings.");
  }
  operatorSettings() {
    const row = this.db.prepare("SELECT revision,data FROM operator_settings WHERE singleton=1").get()!;
    return { revision: Number(row.revision), settings: row.data ? JSON.parse(String(row.data)) as Settings : null };
  }
  operatorReport(page: number) {
    const members = this.db.prepare(`SELECT c.id,c.name, COALESCE(b.builds,0) AS builds,
      p.user_id IS NOT NULL AS paused,COALESCE(w.state,'unprovisioned') AS state,
      (SELECT COUNT(*) FROM customer_apps a WHERE a.user_id=c.id) AS apps
      FROM customers c LEFT JOIN paused_creators p ON p.user_id=c.id
      LEFT JOIN build_limits b ON b.user_id=c.id AND b.day=?
      LEFT JOIN customer_creators w ON w.user_id=c.id
      ORDER BY c.created_at DESC,c.id LIMIT 25 OFFSET ?`).all(isoNow().slice(0,10),page*25) as Member[];
    const history = this.db.prepare("SELECT action,target,at FROM operator_changes ORDER BY id DESC LIMIT 10").all();
    const total = Number(this.db.prepare("SELECT COUNT(*) AS n FROM customers").get()!.n);
    return { members, history, total };
  }
  updateOperator(actor: string, revision: number, change: Settings | { target: string; paused: boolean }) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.operatorSettings().revision !== revision) throw new PilotError(409, "stale_settings", "Another change was saved. Reload before making changes.");
      let action = "Saved builder settings";
      let target = null;
      if ("target" in change) {
        target = change.target;
        if (actor === target || !this.getCustomer(target)) throw new PilotError(400,"invalid_member","Choose a different creator.");
        this.db.prepare(change.paused ? "INSERT OR IGNORE INTO paused_creators VALUES(?)" : "DELETE FROM paused_creators WHERE user_id=?").run(target);
        action = change.paused ? "Paused" : "Resumed";
      } else {
        this.db.prepare("UPDATE operator_settings SET data=? WHERE singleton=1").run(JSON.stringify(change));
      }
      this.db.exec("UPDATE operator_settings SET revision=revision+1 WHERE singleton=1");
      this.db.prepare("INSERT INTO operator_changes(actor,action,target,at) VALUES(?,?,?,?)").run(actor,action,target,isoNow());
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  assertActiveCreator(id: string) {
    if (this.db.prepare("SELECT 1 FROM paused_creators WHERE user_id=?").get(id)) {
      throw new PilotError(403,"creator_paused","New actions are paused. Contact your builder administrator for help.");
    }
  }
  // Called while holding the durable per-creator app-write lock. Unknown
  // submissions count until resolved. These counters never represent credits.
  reserveBuild(id: string, newApp: boolean) {
    this.assertActiveCreator(id);
    const {settings} = this.operatorSettings();
    if (newApp && this.listApps(id).length >= (settings?.appLimit ?? 100)) throw new PilotError(429,"workspace_app_limit","App limit reached. You can still edit existing apps.");
    const day = isoNow().slice(0,10);
    const r = this.db.prepare(`INSERT INTO build_limits VALUES(?,?,1) ON CONFLICT(user_id,day)
      DO UPDATE SET builds=builds+1 WHERE builds < ?`).run(id,day,settings?.dailyLimit ?? Number.MAX_SAFE_INTEGER);
    if (!r.changes) throw new PilotError(429,"daily_limit","Daily build limit reached. Try again after midnight UTC.");
    return { day, settings };
  }
  releaseBuild(id: string, day: string) {
    this.db.prepare("UPDATE build_limits SET builds=builds-1 WHERE user_id=? AND day=? AND builds>0").run(id,day);
  }
  close() { this.db.close(); }
  private encrypt(value: unknown, aad: string): string {
    const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
  }
  private decrypt<T>(value: string, aad: string): T {
    const [version, iv, tag, encrypted] = value.split(".");
    if (version !== "v1" || !iv || !tag || !encrypted) throw new Error("Invalid encrypted customer record.");
    const cipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
    cipher.setAAD(Buffer.from(aad)); cipher.setAuthTag(Buffer.from(tag, "base64"));
    return JSON.parse(Buffer.concat([cipher.update(Buffer.from(encrypted, "base64")), cipher.final()]).toString("utf8")) as T;
  }
  private customer(row: Row | undefined): CustomerRecord | undefined {
    if (!row) return;
    return { id: String(row.id), issuer: String(row.issuer), subject: String(row.subject), externalCreatorId: String(row.external_creator_id), email: row.email ? String(row.email) : undefined, emailVerified: row.email_verified === 1, name: String(row.name), mode: row.mode as CustomerRecord["mode"], createdAt: String(row.created_at) };
  }
  getCustomer(id: string): CustomerRecord | undefined {
    return this.customer(this.db.prepare("SELECT * FROM customers WHERE id = ?").get(id));
  }
  // Only the verified OIDC callback or fixed local demo identities may call this.
  // Email is profile data, never a lookup or merge key.
  upsertIdentity(identity: { issuer: string; subject: string; email?: string; emailVerified: boolean; name: string }): CustomerRecord {
    if (!identity.issuer || !identity.subject || identity.subject.length > 512) throw new Error("Invalid customer identity.");
    const id = randomUUID();
    this.db.prepare(`INSERT INTO customers(id,issuer,subject,external_creator_id,email,email_verified,name,mode,created_at)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(issuer,subject) DO UPDATE SET
      email=excluded.email,email_verified=excluded.email_verified,name=excluded.name`).run(
      id, identity.issuer, identity.subject, `customer_${randomUUID()}`, identity.email || null,
      Number(identity.emailVerified), identity.name, this.mode, isoNow());
    return this.customer(this.db.prepare("SELECT * FROM customers WHERE issuer=? AND subject=?").get(identity.issuer, identity.subject))!;
  }
  createSession(userId: string, expiresAt: number): string {
    const token = randomBytes(32).toString("base64url");
    this.db.prepare("DELETE FROM customer_sessions WHERE expires_at <= ?").run(Date.now());
    this.db.prepare("INSERT INTO customer_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").run(hashCustomerToken(token), userId, expiresAt);
    return token;
  }
  getSession(token: string, now = Date.now()): CustomerSession | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    const row = this.db.prepare("SELECT user_id,expires_at FROM customer_sessions WHERE token_hash=? AND expires_at > ?").get(hashCustomerToken(token), now);
    return row ? { userId: String(row.user_id), expiresAt: Number(row.expires_at) } : undefined;
  }
  deleteSession(token: string) { this.db.prepare("DELETE FROM customer_sessions WHERE token_hash=?").run(hashCustomerToken(token)); }
  allowRenewal(token: string, keyId: number, until: number) {
    this.db.prepare("DELETE FROM renewal_grants WHERE expires_at<=?").run(Date.now());
    this.db.prepare("INSERT INTO renewal_grants VALUES(?,?,?)").run(hashCustomerToken(token),keyId,until);
  }
  renewalAllowed(token: string, userId: string, keyId: number, consume = false) {
    const predicate = "WHERE token_hash=? AND key_id=? AND expires_at>? AND token_hash IN (SELECT token_hash FROM customer_sessions WHERE user_id=? AND expires_at>?)";
    const now = Date.now();
    const sql = consume ? "DELETE FROM renewal_grants "+predicate+" RETURNING key_id" : "SELECT key_id FROM renewal_grants "+predicate;
    return !!this.db.prepare(sql).get(hashCustomerToken(token),keyId,now,userId,now);
  }
  saveOidcAttempt(attempt: OidcAttempt) {
    const stateHash = hashCustomerToken(attempt.state);
    this.db.prepare("DELETE FROM oidc_attempts WHERE expires_at <= ?").run(Date.now());
    this.db.prepare("INSERT INTO oidc_attempts(state_hash,browser_hash,encrypted,expires_at) VALUES(?,?,?,?)").run(stateHash, attempt.browserHash, this.encrypt(attempt, `oidc:${stateHash}`), attempt.expiresAt);
  }
  consumeOidcAttempt(state: string, browserToken: string, now = Date.now()): OidcAttempt | undefined {
    if (state.length > 256 || browserToken.length > 256) return;
    const stateHash = hashCustomerToken(state);
    // One SQL statement consumes it before any token exchange, across processes.
    const row = this.db.prepare("DELETE FROM oidc_attempts WHERE state_hash=? AND browser_hash=? AND expires_at>? RETURNING encrypted").get(stateHash, hashCustomerToken(browserToken), now);
    return row ? this.decrypt<OidcAttempt>(String(row.encrypted), `oidc:${stateHash}`) : undefined;
  }
  getCreator(userId: string): CustomerCreator {
    const row = this.db.prepare("SELECT * FROM customer_creators WHERE user_id=?").get(userId);
    if (!row) return { state: "unprovisioned", updatedAt: isoNow() };
    const data = row.encrypted ? this.decrypt<Omit<CustomerCreator, "state" | "updatedAt">>(String(row.encrypted), `creator:${userId}`) : {};
    return { ...data, state: row.state as CreatorState, updatedAt: String(row.updated_at) };
  }
  claimProvisioning(userId: string): boolean {
    const result = this.db.prepare("INSERT OR IGNORE INTO customer_creators(user_id,state,updated_at) VALUES(?,'provisioning',?)").run(userId, isoNow());
    // Existing failed/ambiguous attempts need explicit reconciliation, never blind retry.
    return Number(result.changes) === 1;
  }
  releaseProvisioning(userId: string): void {
    // Only a positively known preflight failure may release a pristine claim.
    // Ambiguous requests and persisted credentials cannot be cleared by this API.
    this.db.prepare("DELETE FROM customer_creators WHERE user_id=? AND state='provisioning' AND encrypted IS NULL").run(userId);
  }
  recordMissingKey(userId: string, binding: CreatorBinding, provisioned: Record<string,unknown>) {
    const prior = this.getCreator(userId);
    const missedRenewal = prior.state==="ready" && prior.renewalStarted && prior.binding?.expiresAt &&
      Date.parse(prior.binding.expiresAt)<=prior.renewalStarted && prior.binding.keyId!==binding.keyId &&
      binding.expiresAt && Date.parse(binding.expiresAt)>Date.now() && Date.parse(binding.expiresAt)<=prior.renewalStarted+30*86400000+90000;
    if (binding.externalId !== this.getCustomer(userId)?.externalCreatorId ||
        (!missedRenewal && (prior.key || !["provisioning","recovery_required"].includes(prior.state))) ||
        (prior.binding && (prior.binding.id !== binding.id || prior.binding.teamId !== binding.teamId))) {
      throw new PilotError(409,"binding_changed","Workspace identity changed. Contact support.");
    }
    const saved = this.db.prepare("UPDATE customer_creators SET state='recovery_required', encrypted=?,updated_at=? WHERE user_id=? AND state=? AND updated_at=?")
      .run(this.encrypt({binding,provisioned},`creator:${userId}`),isoNow(),userId,prior.state,prior.updatedAt);
    if (!saved.changes) throw new PilotError(409,"binding_changed","Refresh before checking workspace access.");
  }
  logRecovery(actor: string, target: string, action: string) {
    this.db.prepare("INSERT INTO operator_changes(actor,action,target,at) VALUES(?,?,?,?)").run(actor,action,target,isoNow());
  }
  saveCreator(userId: string, value: { key: string; binding?: CreatorBinding; provisioned: Record<string, unknown>; renewalStarted?:number }) {
    const user = this.getCustomer(userId);
    if (!user || !value.key) throw new Error("Invalid creator credentials.");
    const previous = this.getCreator(userId);
    if (value.binding && value.binding.externalId !== user.externalCreatorId) throw new Error("Creator identity does not match customer.");
    if (previous.binding && (!value.binding || previous.binding.id !== value.binding.id || previous.binding.teamId !== value.binding.teamId || previous.binding.externalId !== value.binding.externalId)) throw new Error("Creator binding is immutable.");
    this.db.prepare(`INSERT INTO customer_creators(user_id,state,encrypted,updated_at) VALUES(?,'ready',?,?)
      ON CONFLICT(user_id) DO UPDATE SET state='ready',encrypted=excluded.encrypted,updated_at=excluded.updated_at`).run(userId, this.encrypt(value, `creator:${userId}`), isoNow());
  }
  markCreatorState(userId: string, state: Exclude<CreatorState, "unprovisioned" | "ready">) {
    this.db.prepare(`INSERT INTO customer_creators(user_id,state,updated_at) VALUES(?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at`).run(userId, state, isoNow());
  }
  listApps(userId: string): CustomerApp[] {
    return this.db.prepare("SELECT data FROM customer_apps WHERE user_id=? ORDER BY updated_at DESC").all(userId).map(row => JSON.parse(String(row.data)) as CustomerApp);
  }
  getApp(userId: string, id: string): CustomerApp | undefined {
    const row = this.db.prepare("SELECT data FROM customer_apps WHERE user_id=? AND id=?").get(userId, id);
    return row ? JSON.parse(String(row.data)) as CustomerApp : undefined;
  }
  private validateApp(userId: string, app: CustomerApp, previous?: CustomerApp) {
    if (app.userId !== userId || !app.id || (!app.appId && !["pending", "unknown"].includes(app.submissionState || ""))) throw new Error("App ownership or pending state does not match customer.");
    if (previous && (previous.userId !== userId || previous.id !== app.id || (previous.appId && previous.appId !== app.appId))) throw new Error("Backend app binding is immutable.");
  }
  saveApp(userId: string, app: CustomerApp) {
    const previous = this.getApp(userId, app.id);
    this.validateApp(userId, app, previous);
    if (previous) {
      if (!this.compareAndSwapApp(userId, previous, app)) throw new Error("App changed while saving; reload its latest state.");
    } else {
      this.db.prepare("INSERT INTO customer_apps(user_id,id,data,updated_at) VALUES(?,?,?,?)").run(userId, app.id, JSON.stringify(app), app.updatedAt);
    }
  }
  compareAndSwapApp(userId: string, expected: CustomerApp, next: CustomerApp): boolean {
    this.validateApp(userId, next, expected);
    const result = this.db.prepare("UPDATE customer_apps SET data=?,updated_at=? WHERE user_id=? AND id=? AND data=?").run(JSON.stringify(next), next.updatedAt, userId, expected.id, JSON.stringify(expected));
    return Number(result.changes) === 1;
  }
  discardUnsubmittedApp(userId: string, expected: CustomerApp): boolean {
    if (expected.userId !== userId || expected.appId || expected.submissionState !== "pending") throw new Error("Only an unsubmitted placeholder can be discarded.");
    const result = this.db.prepare("DELETE FROM customer_apps WHERE user_id=? AND id=? AND data=?").run(userId, expected.id, JSON.stringify(expected));
    return Number(result.changes) === 1;
  }
  updateApp(userId: string, id: string, patch: Partial<Omit<CustomerApp, "id" | "userId" | "appId" | "createdAt" | "simulated">>): CustomerApp {
    const previous = this.getApp(userId, id);
    if (!previous) throw new Error("App not found in customer workspace.");
    const allowed = ["jobId", "name", "prompt", "status", "messages", "publishedUrl", "deployState", "updatedAt", "submissionState", "operationToken", "deploymentRequestedAt", "deploymentId"] as const;
    const safe = Object.fromEntries(allowed.filter(key => Object.hasOwn(patch, key)).map(key => [key, patch[key]]));
    const app = { ...previous, ...safe };
    this.saveApp(userId, app); return app;
  }
  claimOperation(userId: string, kind: string): string | null {
    const token = randomUUID();
    const result = this.db.prepare("INSERT OR IGNORE INTO customer_operations(user_id,kind,token,created_at) VALUES(?,?,?,?)").run(userId, kind, token, isoNow());
    return Number(result.changes) === 1 ? token : null;
  }
  releaseOperation(userId: string, kind: string, token: string) {
    this.db.prepare("DELETE FROM customer_operations WHERE user_id=? AND kind=? AND token=?").run(userId, kind, token);
  }
  getPurchase(userId: string, id: string): CustomerPurchase | undefined {
    const row = this.db.prepare("SELECT data FROM customer_purchases WHERE user_id=? AND id=?").get(userId, id);
    return row ? JSON.parse(String(row.data)) as CustomerPurchase : undefined;
  }
  latestPurchase(userId: string): CustomerPurchase | undefined {
    const row = this.db.prepare("SELECT data FROM customer_purchases WHERE user_id=? ORDER BY active DESC,created_at DESC,id DESC LIMIT 1").get(userId);
    return row ? JSON.parse(String(row.data)) as CustomerPurchase : undefined;
  }
  beginPurchase(purchase: CustomerPurchase): boolean {
    if (purchase.checkoutState !== "submitting" || purchase.coreId || purchase.purchaseStatus || purchase.creditsGranted || purchase.checkoutUrl) throw new Error("A purchase must begin without a provider receipt.");
    const result = this.db.prepare("INSERT OR IGNORE INTO customer_purchases(user_id,id,active,data,created_at) VALUES(?,?,1,?,?)").run(purchase.userId, purchase.id, JSON.stringify(purchase), purchase.createdAt);
    return Number(result.changes) === 1;
  }
  savePurchase(expected: CustomerPurchase, next: CustomerPurchase): boolean {
    if (["id", "userId", "packId", "idempotencyKey", "createdAt"].some(k => expected[k as keyof CustomerPurchase] !== next[k as keyof CustomerPurchase]) || (expected.coreId && expected.coreId !== next.coreId)) throw new Error("Purchase identity is immutable.");
    const active = ["resolved", "rejected"].includes(next.checkoutState) ? 0 : 1;
    const result = this.db.prepare("UPDATE customer_purchases SET data=?,active=? WHERE user_id=? AND id=? AND data=?").run(JSON.stringify(next), active, expected.userId, expected.id, JSON.stringify(expected));
    return Number(result.changes) === 1;
  }
}
const registry = globalThis as unknown as { __openOverskillCustomers?: Map<string, CustomerStore> };
export function getCustomerStore(): CustomerStore {
  const mode = ["0", "false"].includes((process.env.OVERSKILL_MOCK || "1").toLowerCase()) ? "live" : "demo";
  const directory = process.env.OPEN_OVERSKILL_DATA_DIR || resolve(process.cwd(), ".data");
  // Key changes create a new handle and fail decryption rather than silently reusing an old key.
  const identity = `${directory}:${mode}:${hashCustomerToken(process.env.OPEN_OVERSKILL_ENCRYPTION_KEY || "local-demo")}`;
  const stores = registry.__openOverskillCustomers ??= new Map();
  if (!stores.has(identity)) stores.set(identity, new CustomerStore(directory, mode));
  const store = stores.get(identity)!;
  if (mode === "live") store.checkInstallation(process.env.OPEN_OVERSKILL_PARENT_TEAM_ID || "", process.env.OPEN_OVERSKILL_OIDC_ISSUER || "");
  return store;
}
