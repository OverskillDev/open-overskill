// Server-only persistence for a single Node instance on private persistent disk.
// There is intentionally no local credit balance or financial ledger here.
import { backup, DatabaseSync } from "node:sqlite";
import { createCipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Settings, Member, CampaignCopy, ManagedCampaign, ManagedTracker, TrackerTemplate, WorkspaceLimits } from "./white-label";
import type { Personalization, QuizBrief, TemplateChange } from "./campaigns";
import { payloadHash, reviewedDeployment, type ReceiptIntent, type SavedIntent } from "./operation-receipt";
import type { SupervisedPilot, SupervisedOffer } from "./customer-configuration";
import { creatorCredentialExpiry, PilotError } from "./pilot-security";
import type { ChatMessage, StatusResponse } from "./types";
import { decryptCustomerRecord, hostedConfiguration, hostedRoster, hostedVolumeSignature, operationReceiptScope, parseCustomerEncryptionKey, requiredCustomerTables } from "./customer-configuration";

// The standalone host loads this store without any presentation modules.
// Check its page size against the dashboard at compile time only.
const accountsPerPage: typeof import("./white-label").accountsPerPage = 25;

export interface CustomerRecord {
  id: string; issuer: string; subject: string; externalCreatorId: string;
  email?: string; emailVerified: boolean; name: string; mode: "demo" | "live"; createdAt: string;
}
export interface CreatorBinding { id: number; keyId: number; externalId: string; teamId: number; expiresAt?: string | null }
export type CreatorState = "unprovisioned" | "provisioning" | "ready" | "recovery_required" | "failed";
export interface CustomerCreator { state: CreatorState; key?: string; binding?: CreatorBinding; provisioned?: Record<string, unknown>; updatedAt: string; renewalStarted?:number }
export type QuizDraft = { revision: string; campaign: Personalization & { question: string } };
export type TrackerReference = Pick<TrackerTemplate, "id" | "version">;
export type TrackerChange =
  | { action: "withdraw_tracker"; reference: TrackerReference }
  | { action: "tracker"; reference?: TrackerReference; title: string; steps: string[]; recipients: string[] };
export interface CustomerApp {
  id: string; userId: string; appId: string; jobId: string | null; name: string; prompt: string;
  status: StatusResponse | null; messages: ChatMessage[]; publishedUrl: string | null;
  deployState: "idle" | "queued" | "demo" | "published";
  createdAt: string; updatedAt: string; simulated: boolean;
  demoExample?: { id: string; edited: boolean };
  demoBrand?: Pick<Settings, "name" | "mark">;
  campaign?: CampaignCopy;
  quizBriefs?: QuizBrief[];
  // One private, render-only copy. Never nest a prior app, message or receipt.
  demoPublication?: Readonly<Pick<CustomerApp, "jobId" | "name" | "prompt" | "campaign" | "demoExample" | "demoBrand"> & {ownerName: string}>;
  demoDomains?: import("./app-domains-types").DomainDetail[];
  domainRequest?: import("./app-domains-types").DomainChange;
  submissionState?: "confirmed" | "unknown" | "pending"; operationToken?: string;
  // Private recovery data. An interrupted edit must not replace the only
  // durable copy of the previous job, conversation and publication receipt.
  requestId?: string;
  // Only a pending first build can consume the creator's saved personalization.
  draftRevision?: string;
  receipt?: SavedIntent;
  priorConfirmed?: Omit<CustomerApp, "priorConfirmed">;
  deployIssue?: string; publicationFailed?: true; deploymentRequestedAt?: string; deploymentId?: number;
  // Private lower bound for the next Core publication receipt on this app.
  previousDeploymentId?: number;
}
export interface OidcAttempt { invitations?: string[]; admin?: boolean; purchaseReturn?: string; renewal?: {userId:string; sessionHash:string; keyId:number}; state: string; browserHash: string; verifier: string; nonce: string; issuer: string; expiresAt: number }
type InvitationChange = { action: "invitation"; ref: string; active: boolean };
export interface CustomerSession { userId: string; expiresAt: number }
export interface CustomerPurchase {
  id: string; userId: string; packId: string; idempotencyKey: string; coreId?: string;
  checkoutState: "submitting" | "open" | "unknown" | "resolved" | "rejected";
  purchaseStatus: string | null; credits: number | null; priceCents: number | null;
  currency: "USD"; checkoutUrl: string | null; creditsGranted: boolean;
  readAvailable?: boolean;
  verifyReference?: true;
  createdAt: string; updatedAt: string;
}
export const hashCustomerToken = (value: string) => createHash("sha256").update(value).digest("hex");
export const MAX_WORKSPACE_APPS = 100;
export const DEFAULT_WORKSPACE_LIMITS = { appLimit: MAX_WORKSPACE_APPS, dailyLimit: 50 } as const;
const creatorPaused = () => new PilotError(403,"creator_paused","New actions are paused. Contact your builder administrator for help.");
const purchaseClosed = () => new PilotError(403,"supervised_purchase_closed","Checkout is closed for this supervised pilot. No new order was sent. Refresh the original purchase for its status.");
const buildClosed = () => new PilotError(403,"supervised_build_closed","This pilot needs approval for this build or edit against its confirmed receipt. No new request was sent.");
const publishClosed = () => new PilotError(403,"supervised_publish_closed","This pilot has no approval for this publication or domain change. No request was sent.");
type PilotStage = "build" | "edit" | "publish";
function matchesQuote(offer: SupervisedOffer, order: Pick<CustomerPurchase,"packId"|"priceCents"|"credits"|"currency">) {
  return order.packId === offer.packId && order.credits === offer.credits && order.priceCents === offer.priceCents && order.currency === "USD";
}
function receiptIssue(id: string, offer: SupervisedOffer, order?: CustomerPurchase) {
  if (!offer.receiptId || !order || order.userId !== id || order.coreId !== offer.receiptId || !matchesQuote(offer,order))
    return "offer_receipt_mismatch";
  if (order.checkoutState !== "resolved" || order.purchaseStatus !== "completed" ||
      order.readAvailable !== true || order.creditsGranted !== true) return "offer_receipt_unconfirmed";
}
function requireHostedSupervision() {
  if (process.env.OPEN_OVERSKILL_HOSTED !== "1" && process.env.OPEN_OVERSKILL_DRAFT_ZONE !== undefined)
    throw new PilotError(503,"hosted_live_required","Private drafts require a dedicated hosted installation.");
  if (process.env.OPEN_OVERSKILL_HOSTED !== "1" && (process.env.OPEN_OVERSKILL_SUPERVISED_BUYER !== undefined ||
      process.env.OPEN_OVERSKILL_SUPERVISED_OFFER !== undefined || process.env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER !== undefined ||
      process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER !== undefined)) throw new PilotError(503,"hosted_live_required","A supervised pilot requires a dedicated hosted installation.");
}
const draftChanged = () => new PilotError(409,"draft_changed","Your saved quiz changed. Refresh your workspace before continuing.");
const draftScope = (userId: string, revision: string) => JSON.stringify(["quiz-draft-v1", userId, revision]);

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

function hostedStorageError(): never {
  throw new PilotError(503, "hosted_storage_unavailable", "Check the original private volume, key and installation settings.");
}

function privateVolume(directory: string) {
  const stat = lstatSync(directory);
  if (realpathSync(directory) !== directory || !stat.isDirectory() ||
      stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o700) hostedStorageError();
  accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
}

function databaseIdentity(file: string) {
  const stat = lstatSync(file);
  for (const entry of [stat, ...["-wal", "-shm", "-journal"].map(suffix => lstatSync(file + suffix, {throwIfNoEntry:false}))]) {
    if (entry && (!entry.isFile() || entry.nlink !== 1 || entry.uid !== process.getuid!() ||
        (entry.mode & 0o777) !== 0o600)) hostedStorageError();
  }
  return [stat.dev, stat.ino].join(":");
}

// The offline offer check must never create a journal or ignore a committed
// WAL. Require a stopped, settled database before and after reading it.
function settledVersion(file: string) {
  const stat = lstatSync(file, { bigint:true });
  if (["-wal","-shm","-journal"].some(s => lstatSync(file + s, {throwIfNoEntry:false}))) hostedStorageError();
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

export class CustomerStore {
  private db: DatabaseSync;
  private host?: { lease: DatabaseSync; file: string; identity: string };
  private key: Buffer;
  private volume?: { file: string; identity: string; signature: string; settled?: string };
  private readonly pilot?: SupervisedPilot;
  constructor(public readonly directory: string, public readonly mode: "demo" | "live", initializeHosted = false, inspectOffer = false) {
    if (typeof window !== "undefined") throw new Error("Customer storage is server-only.");
    if (!isAbsolute(directory)) throw new Error("Customer storage directory must be absolute.");
    const file = join(directory, `customers-${mode}.sqlite`);
    requireHostedSupervision();
    const hosted = process.env.OPEN_OVERSKILL_HOSTED === "1" ? hostedConfiguration() : undefined;
    this.pilot = hosted?.supervised;
    if ((initializeHosted && !hosted) || (inspectOffer && (!hosted || initializeHosted))) hostedStorageError();
    if (hosted) {
      if (mode !== "live" || directory !== process.env.OPEN_OVERSKILL_DATA_DIR) hostedStorageError();
      privateVolume(directory);
      // A snapshot can contain stale sessions. Only a prepared, separate
      // restore may be served. Also refuse interrupted copies.
      for (const name of ["backup.json", ".preparing"]) {
        if (lstatSync(join(directory, name), { throwIfNoEntry: false })) hostedStorageError();
      }
      this.key = encryptionKey(directory, true);
      const signature = hostedVolumeSignature(this.key, hosted);
      if (initializeHosted) {
        if (readdirSync(directory).length) hostedStorageError();
        writeFileSync(file, "", { flag:"wx", mode:0o600 });
      }
      this.volume = { file, signature, identity: databaseIdentity(file) };
      // No automatic replacement on restart. Ordinary opens must see the
      // original marker and tables, including committed WAL transactions.
      if (inspectOffer) {
        this.volume.settled = settledVersion(file);
        this.db = new DatabaseSync(pathToFileURL(file).href + "?mode=ro&immutable=1", {readOnly:true});
      } else this.db = new DatabaseSync(pathToFileURL(file).href + "?mode=rw");
      if (!initializeHosted) {
        try {
          this.db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000");
          this.verifyHostedVolume();
          this.checkInstallation(hosted.team, hosted.issuerValue);
          const tables = new Set(this.db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
          for (const name of requiredCustomerTables) if (!tables.has(name)) hostedStorageError();
          if (hosted.managedAdmin) {
            if (!tables.has("client_invitations")) hostedStorageError();
            this.db.prepare("SELECT ref,grant_id FROM client_invitations LIMIT 1").get();
          }
          this.checkBuildRequestSchema();
          if (!this.db.prepare("SELECT 1 FROM operator_settings WHERE singleton=1").get() ||
              this.db.prepare("SELECT 1 FROM customers WHERE mode!='live' OR issuer!=? LIMIT 1").get(hosted.issuerValue))
            hostedStorageError();
          if (!inspectOffer) this.db.exec("PRAGMA journal_mode=WAL");
          return;
        } catch { this.db.close(); hostedStorageError(); }
      }
    } else {
      noSymlink(directory);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if ((lstatSync(directory).mode & 0o077) !== 0) throw new Error("Customer storage directory must be private (mode 0700).");
      this.key = encryptionKey(directory, mode === "live");
      noSymlink(file);
      this.db = new DatabaseSync(file);
      try {
        // Never adopt a hosted installation or copied archive as a local
        // database. Local mode does not enforce the hosted invitation list.
        if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='hosted_volume' COLLATE NOCASE").get()) hostedStorageError();
        chmodSync(file, 0o600);
      } catch (error) { this.db.close(); throw error; }
    }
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
      CREATE TABLE IF NOT EXISTS operator_templates (
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, content TEXT NOT NULL, recipients TEXT
      );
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
    this.appTransaction(() => this.ensureBuildRequestSchema());
    if (hosted && this.volume) {
      this.db.exec("BEGIN IMMEDIATE; CREATE TABLE hosted_volume (singleton INTEGER PRIMARY KEY CHECK(singleton=1), signature TEXT NOT NULL)");
      if (hosted.managedAdmin) this.db.exec(`CREATE TABLE client_invitations (
        ref TEXT NOT NULL PRIMARY KEY, grant_id TEXT UNIQUE
      )`);
      this.db.prepare("INSERT INTO hosted_volume VALUES(1,?)").run(this.volume.signature);
      this.checkInstallation(hosted.team, hosted.issuerValue, true);
      this.db.exec("COMMIT");
    }
  }
  // A pre-receipt database has version zero. Once upgraded, a missing journal
  // must stop writes, never silently remove duplicate-request protection.
  private checkBuildRequestSchema() {
    const version = this.db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      if (this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_build_requests'").get() ||
        this.db.prepare("SELECT 1 FROM customer_apps WHERE json_extract(data,'$.requestId') IS NOT NULL LIMIT 1").get()) {
        throw new Error("Incomplete build request migration.");
      }
      return false;
    }
    if (version !== 1) throw new Error("Unsupported customer storage version.");
    const pk = this.db.prepare("SELECT name FROM pragma_table_info('customer_build_requests') WHERE pk>0 ORDER BY pk").all();
    if (pk.map(row => row.name).join(",") !== "user_id,request_id" ||
      this.db.prepare(`SELECT 1 FROM customer_apps a WHERE json_extract(a.data,'$.requestId') IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM customer_build_requests r WHERE r.user_id=a.user_id AND r.app_id=a.id
          AND r.request_id=json_extract(a.data,'$.requestId')) LIMIT 1`).get()) {
      throw new Error("The saved builds and request records do not match.");
    }
    return true;
  }
  private ensureBuildRequestSchema() {
    if (this.checkBuildRequestSchema()) return;
    this.db.exec(`CREATE TABLE customer_build_requests (
      user_id TEXT NOT NULL, request_id TEXT NOT NULL, app_id TEXT NOT NULL,
      PRIMARY KEY(user_id, request_id),
      FOREIGN KEY(user_id, app_id) REFERENCES customer_apps(user_id, id) DEFERRABLE INITIALLY DEFERRED
    ); PRAGMA user_version=1`);
  }
  verifyHostedVolume(full = false) {
    const volume = this.volume;
    if (!volume) hostedStorageError();
    privateVolume(this.directory);
    if (this.host && databaseIdentity(this.host.file) !== this.host.identity) hostedStorageError();
    if (databaseIdentity(volume.file) !== volume.identity ||
        this.db.prepare("SELECT signature FROM hosted_volume WHERE singleton=1").get()?.signature !== volume.signature ||
        !this.db.prepare("SELECT 1 FROM operator_installation WHERE singleton=1").get()) hostedStorageError();
    if (full && (this.db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok" ||
        this.db.prepare("PRAGMA foreign_key_check").get())) hostedStorageError();
    if (volume.settled && settledVersion(volume.file) !== volume.settled) hostedStorageError();
  }
  // Only the hosted launcher may decide that a write outlived its process.
  // A separate empty SQLite file holds a process-lifetime writer lock, so
  // ordinary checks and a second listener cannot take over an active setup.
  // The OS releases the lock even on a hard stop. No credentials live here.
  private takeHostedLease() {
    if (!this.volume || this.host) hostedStorageError();
    this.verifyHostedVolume(true);
    const file = join(this.directory, "hosted-run.sqlite");
    try { writeFileSync(file, "", { flag:"wx", mode:0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const identity = databaseIdentity(file);
    const lease = new DatabaseSync(pathToFileURL(file).href + "?mode=rw");
    try {
      lease.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
      if (databaseIdentity(file) !== identity) hostedStorageError();
      this.host = { lease, file, identity };
    } catch { lease.close(); hostedStorageError(); }
  }
  // Serialize snapshots with hosted startup, without applying any of the
  // interrupted-write transitions in beginHostedSession to the source.
  async backupHosted(file: string) {
    this.takeHostedLease();
    await backup(this.db, file);
    this.verifyHostedVolume(true);
  }
  beginHostedSession() {
    this.takeHostedLease();
    try {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        // Upgrade existing hosted installations only after taking the lease.
        this.ensureBuildRequestSchema();
        this.reconcileInvitationRoster();
        // A missing response cannot prove whether Core created a team.
        // Require a metadata lookup. Never clear or replay a creation claim.
        this.db.prepare(`UPDATE customer_creators SET state='recovery_required',updated_at=?
          WHERE state='provisioning' AND encrypted IS NULL`).run(isoNow());
        // Interrupted rotations may already have revoked the previous key.
        // Preserve the binding as a constraint, but require fresh metadata.
        this.db.exec(`INSERT OR IGNORE INTO customer_operations(user_id,kind,token,created_at)
          SELECT o.user_id,'credential-review',o.token,o.created_at
          FROM customer_operations o JOIN customer_creators c ON c.user_id=o.user_id
          WHERE o.kind='credential-recovery' AND c.state='recovery_required';
          DELETE FROM customer_operations WHERE kind='credential-recovery';
          COMMIT`);
      } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    } catch {
      this.host?.lease.close();
      this.host = undefined;
      hostedStorageError();
    }
  }
  // Never let a different operator inherit another installation’s customers.
  checkInstallation(team: string, issuer: string, bind = false) {
    if (bind) this.db.prepare("INSERT OR IGNORE INTO operator_installation VALUES(1,?,?)").run(team,issuer);
    const row = this.db.prepare("SELECT team,issuer FROM operator_installation WHERE singleton=1").get();
    if (row && (row.team !== team || row.issuer !== issuer)) throw new PilotError(503,"operator_installation_changed","This storage belongs to another operator or issuer. Check your installation settings.");
  }
  // Only the host may define the roster. Its scope is part of the volume
  // signature. One owner can change admission without ever receiving a subject.
  private invitationRoster(options: {subject?: string; members?: boolean} = {}) {
    if (!this.volume) return;
    const config = hostedConfiguration();
    if (hostedVolumeSignature(this.key,config) !== this.volume.signature) hostedStorageError();
    if (!config.managedAdmin) return;
    const clients = hostedRoster().clients;
    if (!clients) hostedStorageError();
    // A supervised upgrade clears grants but must retain the original roster
    // references so an owner can recognize and reinvite the same clients.
    const rosterScope = hostedVolumeSignature(this.key, config, false, true);
    return clients.filter(c => options.subject === undefined || c.subject === options.subject).map(({subject,label}) => {
      const ref = createHmac("sha256", this.key)
        .update(JSON.stringify(["client-slot/v1", rosterScope, subject, label])).digest("base64url");
      const row = this.db.prepare("SELECT grant_id FROM client_invitations WHERE ref=?").get(ref);
      const member = options.members
        ? this.db.prepare(`SELECT c.id, w.state FROM customers c LEFT JOIN customer_creators w ON w.user_id=c.id
            WHERE c.issuer=? AND c.subject=?`).get(config.issuerValue,subject)
        : undefined;
      return {ref, label, subject, grant:row?.grant_id as string | null | undefined,
        memberId:member ? String(member.id) : undefined,
        setupHeld:!!member?.state && member.state !== "ready"};
    });
  }
  // A removed or renamed roster slot cannot inherit an old grant or keep
  // sessions alive when a hosting administrator reconfigures the service.
  private reconcileInvitationRoster() {
    const roster = this.invitationRoster();
    if (!roster) return;
    for (const {ref} of this.db.prepare("SELECT ref FROM client_invitations").all()) {
      if (!roster.some(slot => slot.ref === ref)) {
        this.db.prepare("DELETE FROM client_invitations WHERE ref=?").run(ref);
      }
    }
    const admitted = [process.env.OPEN_OVERSKILL_ADMIN_SUBJECT!,...roster.filter(slot=>slot.grant).map(slot=>slot.subject)];
    const placeholders = admitted.map(()=>"?").join(",");
    this.db.prepare(`DELETE FROM customer_sessions WHERE user_id IN
      (SELECT id FROM customers WHERE subject NOT IN (${placeholders}))`).run(...admitted);
  }
  // Scope a waiting selection to this specific invitation, including its
  // roster slot and grant. Revocation, restore or a new grant breaks the link.
  private pendingRecipient(ref: string, grant: string) {
    return "pending_" + createHmac("sha256",this.key)
      .update(JSON.stringify(["pending-quiz/v1",ref,grant])).digest("base64url");
  }
  invitationReport() {
    return this.invitationRoster({members:true})?.map(({ref,label,grant,memberId,subject,setupHeld}) => ({
      ref, label, active:!!grant, previouslyInvited:grant !== undefined, ...(memberId ? {memberId} : {}),
      ...(grant && setupHeld ? {setupHeld:true as const} : {}),
      ...this.pilotGuidance(subject),
      // A declined attempt can leave both app and daily counts at zero.
      // Give Admin only a presentation hint, never the receipt or attempt.
      ...(grant && memberId && this.supervised && this.pilotToken(memberId,"build") !== undefined
        ? {quizShortcutHeld:true as const} : {}),
      ...(!memberId && grant ? {pendingRecipient:this.pendingRecipient(ref,grant)} : {}),
    }));
  }
  // Pin each pending OIDC attempt to the grants active when login began.
  // Every re-invitation gets a new grant. A peer's login remains valid.
  activeInvitationGrants() {
    return this.invitationRoster()?.flatMap(slot => slot.grant ? [slot.grant] : []);
  }
  hasInvitation(subject: string, startingGrants?: string[]) {
    const roster = this.invitationRoster({subject});
    if (!roster) return true; // Direct admission still requires the host's exact subject check.
    const grant = roster.find(slot=>slot.subject===subject)?.grant;
    return !!grant && (!startingGrants || startingGrants.includes(grant));
  }
  private changeInvitation(actor: string, change: InvitationChange) {
    const slot = this.invitationRoster({members:true})?.find(entry=>entry.ref===change.ref);
    const owner = this.getCustomer(actor);
    if (!slot || !owner?.emailVerified || owner.subject !== process.env.OPEN_OVERSKILL_ADMIN_SUBJECT ||
        owner.issuer !== process.env.OPEN_OVERSKILL_OIDC_ISSUER || slot.memberId === actor || !!slot.grant === change.active) {
      throw new PilotError(409, "invitation_unavailable", "Refresh the approved clients before changing access.");
    }
    this.db.prepare(`INSERT INTO client_invitations(ref,grant_id) VALUES(?,?)
      ON CONFLICT(ref) DO UPDATE SET grant_id=excluded.grant_id`).run(slot.ref,change.active ? randomUUID() : null);
    // Removing sessions also removes renewal grants by foreign key. Preserve
    // independent pause settings, drafts, receipts, credentials and balances.
    if (slot.memberId) this.db.prepare("DELETE FROM customer_sessions WHERE user_id=?").run(slot.memberId);
    return { action: (change.active ? "Invited " : "Removed access for ") + slot.label, target: slot.memberId ?? null };
  }
  operatorSettings() {
    const row = this.db.prepare("SELECT revision,data FROM operator_settings WHERE singleton=1").get()!;
    return { revision: Number(row.revision), settings: row.data ? JSON.parse(String(row.data)) as Settings : null };
  }
  accountPage(id: string) {
    // Mirror the directory order, including sign-ins with identical timestamps.
    const row = this.db.prepare(`SELECT (SELECT COUNT(*) FROM customers c
      WHERE c.created_at > client.created_at OR (c.created_at = client.created_at AND c.id < client.id)
      ) AS preceding FROM customers client WHERE client.id=?`).get(id);
    return row ? Math.floor(Number(row.preceding) / accountsPerPage) : undefined;
  }
  operatorReport(page: number) {
    const members = this.db.prepare(`SELECT c.id,c.name, COALESCE(b.builds,0) AS builds,
      p.user_id IS NOT NULL AS paused,COALESCE(w.state,'unprovisioned') AS state,
      (SELECT COUNT(*) FROM customer_apps a WHERE a.user_id=c.id) AS apps
      FROM customers c LEFT JOIN paused_creators p ON p.user_id=c.id
      LEFT JOIN build_limits b ON b.user_id=c.id AND b.day=?
      LEFT JOIN customer_creators w ON w.user_id=c.id
      ORDER BY c.created_at DESC,c.id LIMIT ? OFFSET ?`).all(isoNow().slice(0,10),accountsPerPage,page*accountsPerPage) as Member[];
    const history = this.db.prepare("SELECT action,target,at FROM operator_changes ORDER BY id DESC LIMIT 10").all();
    const total = Number(this.db.prepare("SELECT COUNT(*) AS n FROM customers").get()!.n);
    return { members, history, total };
  }
  templates(): ManagedCampaign[] {
    return this.db.prepare("SELECT * FROM operator_templates ORDER BY rowid DESC").all().map(row => ({
      ...JSON.parse(String(row.content)), id: String(row.id), version: Number(row.version),
      recipients: row.recipients === null ? null : JSON.parse(String(row.recipients)),
    }));
  }
  // Only a local demo that has saved a tracker needs this table. Quiz and
  // hosted installations keep their existing schemas and migration paths.
  trackers(): ManagedTracker[] {
    if (this.mode !== "demo" || !this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='demo_trackers'").get()) return [];
    return this.db.prepare("SELECT * FROM demo_trackers ORDER BY rowid DESC").all().map(row => ({
      id: String(row.id), version: Number(row.version), title: String(row.title),
      steps: JSON.parse(String(row.steps)), recipients: JSON.parse(String(row.recipients)),
    }));
  }
  private demoRecipient(id: string) {
    const user = this.getCustomer(id);
    return user?.mode === "demo" && user.issuer === "urn:open-overskill:local-demo" &&
      (user.subject === "bob" || user.subject === "cara") &&
      !this.db.prepare("SELECT 1 FROM paused_creators WHERE user_id=?").get(id);
  }
  visibleTrackers(userId: string): TrackerTemplate[] {
    if (this.mode !== "demo" || !this.demoRecipient(userId)) return [];
    const creator = this.getCreator(userId);
    if (creator.state !== "ready" || !creator.key || !creator.provisioned) return [];
    return this.trackers().filter(t => t.recipients.includes(userId)).map(({id, version, title, steps}) => ({id, version, title, steps}));
  }
  private changeTracker(actor: string, change: TrackerChange): string {
    const owner = this.getCustomer(actor);
    if (this.mode !== "demo" || owner?.issuer !== "urn:open-overskill:local-demo" || owner.subject !== "alice") {
      throw new PilotError(403, "operator_required", "Only the demo administrator can manage trackers.");
    }
    const library = this.trackers();
    const ref = change.reference;
    const previous = ref && library.find(t => t.id === ref.id && t.version === ref.version);
    if (ref && !previous) throw new PilotError(409, "stale_template", "This tracker changed. Reload before editing it.");
    if (change.action === "withdraw_tracker") {
      this.db.prepare("DELETE FROM demo_trackers WHERE id=?").run(change.reference.id);
      return `Withdrew tracker ${previous!.title} v${previous!.version}`;
    }
    if (!previous && library.length >= 12) throw new PilotError(409, "tracker_limit", "Withdraw a tracker before adding another. The library holds 12.");
    const titleKey = (s: string) => s.normalize().toLowerCase().replace(/\s+/gu, " ");
    if (library.some(t => t.id !== previous?.id && titleKey(t.title) === titleKey(change.title))) {
      throw new PilotError(400, "duplicate_template_name", "Another tracker uses this name. Choose a different name.");
    }
    if (!change.recipients.every(id => this.demoRecipient(id))) {
      throw new PilotError(400, "invalid_audience", "Choose existing demo clients who are not paused.");
    }
    // Even an audience-only change retires every earlier reference.
    const version = (previous?.version ?? 0) + 1;
    this.db.exec(`CREATE TABLE IF NOT EXISTS demo_trackers (
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, title TEXT NOT NULL, steps TEXT NOT NULL, recipients TEXT NOT NULL)`);
    this.db.prepare(`INSERT INTO demo_trackers VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      version=excluded.version,title=excluded.title,steps=excluded.steps,recipients=excluded.recipients`)
      .run(previous?.id ?? randomUUID(), version, change.title, JSON.stringify(change.steps), JSON.stringify(change.recipients));
    return `Shared tracker ${change.title} v${version}`;
  }
  // Run inside the operator write transaction. Profiles outlive invitations.
  // A pause affects the client's actions, never the identity of their account.
  private currentClients(ids: string[], allowPending = false) {
    const roster = this.invitationReport();
    if (!roster) return ids.every(id => !!this.getCustomer(id));
    return ids.every(id => roster.some(slot => slot.active &&
      (slot.memberId === id || (allowPending && slot.pendingRecipient === id))));
  }
  private changeTemplate(change: TemplateChange): string {
    const ref = change.reference;
    const library = this.templates();
    const previous = ref && library.find(t => t.id === ref.id && t.version === ref.version);
    if (ref && !previous) throw new PilotError(409, "stale_template", "The template changed. Reload before editing it.");
    if (change.action === "withdraw") {
      this.db.prepare("DELETE FROM operator_templates WHERE id=?").run(change.reference.id);
      return `Withdrew ${previous!.title} v${previous!.version}`;
    }
    if (change.action === "extend_audience") {
      // Keep the content version pinned by unbuilt quizzes. Only additions are
      // safe here. A removal must still retire the old version, even if the
      // owner later shares the template with the same client again.
      const next = change.recipients;
      if (!previous?.recipients || (next !== null && (
        next.length <= previous.recipients.length || !previous.recipients.every(id => next.includes(id)) ||
        !this.currentClients(next, true)
      ))) {
        throw new PilotError(400, "invalid_audience", "Keep the existing clients and add at least one more active recipient.");
      }
      this.db.prepare("UPDATE operator_templates SET recipients=? WHERE id=? AND version=?")
        .run(next && JSON.stringify(next), previous.id, previous.version);
      return `Expanded audience for ${previous.title} v${previous.version}`;
    }
    if (!previous && library.length >= 25) throw new PilotError(409, "template_limit", "Withdraw a template before adding another. The library holds 25.");
    const titleKey = (s: string) => s.normalize().toLowerCase().replace(/\s+/gu," ");
    if (library.some(item => item.id !== previous?.id && titleKey(item.title) === titleKey(change.content.title))) {
      throw new PilotError(400, "duplicate_template_name", "Another quiz uses this name. Give this quiz a different name.");
    }
    if (change.recipients && !this.currentClients(change.recipients,true)) {
      throw new PilotError(400, "invalid_audience", "Refresh the accounts and choose creators who still have sign-in access.");
    }
    const version = (previous?.version ?? 0) + 1;
    this.db.prepare(`INSERT INTO operator_templates VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      version=excluded.version,content=excluded.content,recipients=excluded.recipients`)
      .run(previous?.id ?? randomUUID(), version, JSON.stringify(change.content), change.recipients && JSON.stringify(change.recipients));
    return `Published ${change.content.title} v${version}`;
  }
  updateOperator(actor: string, revision: number, change: Settings | TemplateChange | TrackerChange | InvitationChange | { target: string; paused: boolean }) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.operatorSettings().revision !== revision) throw new PilotError(409, "stale_settings", "Another change was saved. Reload before making changes.");
      let action = "Saved builder settings";
      let target = null;
      if ("action" in change) {
        if (change.action === "invitation") ({action,target} = this.changeInvitation(actor,change));
        else if (change.action === "tracker" || change.action === "withdraw_tracker") action = this.changeTracker(actor,change);
        else action = this.changeTemplate(change);
      } else if ("target" in change) {
        target = change.target;
        if (actor === target || !this.currentClients([target])) throw new PilotError(400,"invalid_member","Choose a different creator with sign-in access.");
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
    if (this.db.prepare("SELECT 1 FROM paused_creators WHERE user_id=?").get(id)) throw creatorPaused();
  }
  get supervised() { return !!this.pilot; }
  // Recovery belongs to the entire installation. The lock is stored on
  // the administrator and survives new invitations and refreshed offers.
  get restoredPilot() {
    return this.supervised && !!this.db.prepare("SELECT 1 FROM customer_operations WHERE kind='supervised-restored-v1' LIMIT 1").get();
  }
  get boundedAgency() { return this.pilot?.agency === true; }
  // Display guidance only. Purchasing and generation still require separate checks.
  pilotGuidance(subject: string) {
    if (!this.pilot?.agency || !this.pilot.subjects.includes(subject) || this.restoredPilot) return {};
    return { pilotRole: subject === this.pilot.buyer ? "pack_review" as const : "quiz_only" as const };
  }
  // A supervised installation can quote exactly one named client. Until the
  // host has compared that client's actual offer, both clients can only plan.
  canReviewCatalog(id: string) {
    if (!this.pilot) return true;
    const user = this.getCustomer(id);
    return !!user?.emailVerified && user.mode === "live" && user.subject === this.pilot.buyer &&
      user.issuer === process.env.OPEN_OVERSKILL_OIDC_ISSUER && this.hasInvitation(user.subject);
  }
  private approvedOffer(id: string) {
    const offer = this.pilot?.offer;
    if (!offer || Date.now() >= Date.parse(offer.expiresAt) || !this.canReviewCatalog(id) ||
        this.restoredPilot ||
        this.db.prepare("SELECT 1 FROM paused_creators WHERE user_id=?").get(id)) return;
    const creator = this.getCreator(id);
    if (creator.state !== "ready" || creator.binding?.teamId !== offer.teamId ||
        creator.binding.externalId !== this.getCustomer(id)?.externalCreatorId) return;
    return offer;
  }
  private pilotToken(id: string, stage: PilotStage): string | undefined {
    const row = this.db.prepare("SELECT token FROM customer_operations WHERE user_id=? AND kind=?")
      .get(id,"supervised-"+stage+"-v1");
    return row && String(row.token);
  }
  reviewedPublication(id:string, app:Pick<CustomerApp,"appId"|"jobId">) {
    return this.publicationApproval(id,app)?.body;
  }
  publicationApproval(id:string, app:Pick<CustomerApp,"appId"|"jobId">) {
    if (!this.boundedAgency) return;
    const offer = this.approvedOffer(id);
    if (offer && offer.appId === app.appId && offer.expectedJobId === app.jobId) {
      const body = reviewedDeployment(offer);
      if (body) return {body, deadline:Date.parse(offer.expiresAt)};
    }
  }
  private matchesPublication(offer:SupervisedOffer, appId:string, jobId:string|null, payload:string) {
    const body = reviewedDeployment(offer);
    return !!body && appId === offer.appId && jobId === body.expected_job_id &&
      payloadHash("deploy",appId,body) === payload;
  }
  // A slot is spent at reservation. Its token binds the original receipt
  // and local project even if the host clears the offer during recovery.
  private pilotClaim(stage: PilotStage, id: string, project: string, binding: number, offer: SupervisedOffer) {
    return createHmac("sha256",this.key).update(JSON.stringify(["agency-claim/v1",stage,id,project,binding,
      offer.teamId,offer.receiptId,offer.packId,offer.priceCents,offer.credits])).digest("hex");
  }
  private claimAgencyStage(stage: PilotStage, id: string, app: CustomerApp) {
    const offer = this.approvedOffer(id);
    const receipt = app.receipt;
    if (!offer?.receiptId || !receipt || receipt.kind !== (stage === "publish" ? "deploy" : stage) ||
        receipt.teamId !== offer.teamId || receipt.bindingId !== this.getCreator(id).binding?.id ||
        app.userId !== id || app.simulated !== false ||
        (stage === "publish" && !this.matchesPublication(offer,app.appId,app.jobId,receipt.payloadSha256))) return false;
    return this.db.prepare("INSERT OR IGNORE INTO customer_operations(user_id,kind,token,created_at) VALUES(?,?,?,?)")
      .run(id,"supervised-"+stage+"-v1",this.pilotClaim(stage,id,app.id,receipt.bindingId,offer),isoNow()).changes === 1;
  }
  private acceptedClaim(claim: string, app: CustomerApp) {
    return claim + "." + createHmac("sha256",this.key)
      .update(JSON.stringify(["agency-accepted/v1",claim,app.appId,app.jobId])).digest("hex");
  }
  private continuation(id: string, offer: SupervisedOffer) {
    if (!this.boundedAgency || !offer.stage || !offer.expectedJobId || !offer.previewReviewed) return;
    const binding = this.getCreator(id).binding;
    const apps = this.listApps(id);
    const app = apps[0];
    if (!binding || apps.length !== 1 || app.userId !== id || app.simulated !== false ||
        app.appId !== offer.appId || app.jobId !== offer.expectedJobId || app.submissionState !== "confirmed" ||
        app.status?.status !== "completed" || app.status.job_id !== app.jobId || app.status.app_id !== app.appId ||
        app.deployState !== "idle" || app.publishedUrl || app.deploymentId || app.previousDeploymentId ||
        app.deploymentRequestedAt || app.operationToken || app.receipt || app.priorConfirmed ||
        this.db.prepare("SELECT 1 FROM customer_operations WHERE user_id=? AND kind='app-write'").get(id)) return;
    // An old UUID-only marker proves the slot was spent, never which app
    // resulted. A rejected edit cannot qualify the first job for publishing.
    const previous = offer.stage === "edit" ? "build" : "edit";
    const expected = this.pilotClaim(previous,id,app.id,binding.id,offer);
    if (this.pilotToken(id,previous) !== this.acceptedClaim(expected,app)) return;
    const state = this.pilotToken(id,offer.stage) ? "used" as const : "one" as const;
    return {stage:offer.stage,appId:app.id,expectedJobId:app.jobId,state};
  }
  // An absent app could also mean the app list is stale. Only a recorded
  // first-build refusal for this client confirms that the request failed.
  private declinedFirstBuild(id: string) {
    return !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='declined_builds'").get() &&
      !!this.db.prepare("SELECT 1 FROM declined_builds WHERE user_id=? AND local_app IS NULL LIMIT 1").get(id);
  }
  private pilotLimits(id: string): WorkspaceLimits["supervised"] {
    if (!this.pilot) return;
    const offer = this.approvedOffer(id);
    const order = this.latestPurchase(id);
    const attempted = this.pilotToken(id,"build") !== undefined;
    const funded = offer && !receiptIssue(id,offer,order);
    const continuation = attempted && funded && offer && this.continuation(id,offer);
    return {
      ...(this.restoredPilot && {restored:true as const}),
      checkout: order ? "used" : offer && !offer.receiptId ? "one" : "closed",
      build: attempted ? "used" : funded && !offer.stage ? "one" : "closed",
      ...(attempted && !this.restoredPilot && this.declinedFirstBuild(id) && {buildDeclined:true as const}),
      ...(continuation && {continuation}),
    };
  }
  // Host CLI only. Report the local match for the configured step, never a
  // grant to spend. The normal request path still has to verify remote state.
  checkHostedOffer() {
    if (!this.volume?.settled) hostedStorageError();
    if (!this.pilot) return {reason:"offer_not_supervised"};
    if (this.restoredPilot) return {reason:"offer_restored"};
    const {buyer,offer} = this.pilot;
    if (!offer) return {reason:"offer_missing"};
    if (Date.now() >= Date.parse(offer.expiresAt)) return {reason:"offer_expired"};
    const id = this.invitationRoster({subject:buyer,members:true})?.[0]?.memberId;
    if (!id || !this.canReviewCatalog(id)) return {reason:"offer_buyer_unavailable"};
    const creator = this.getCreator(id);
    if (creator.state !== "ready" || !creator.key || !creator.provisioned || !creator.binding ||
        creatorCredentialExpiry(creator.provisioned).expired) return {reason:"offer_buyer_unavailable"};
    if (creator.binding.teamId !== offer.teamId) return {reason:"offer_workspace_mismatch"};
    if (!this.approvedOffer(id)) return {reason:"offer_buyer_unavailable"};
    const stage = offer.stage ?? (offer.receiptId ? "build" : "checkout");
    if (stage === "checkout") {
      if (this.db.prepare("SELECT 1 FROM customer_purchases LIMIT 1").get()) return {reason:"offer_stage_used"};
    } else {
      if (this.pilotToken(id,stage) !== undefined) return {reason:"offer_stage_used"};
      const reason = receiptIssue(id,offer,this.latestPurchase(id));
      if (reason) return {reason};
      if (offer.stage && this.pilotLimits(id)?.continuation?.state !== "one") return {reason:"offer_revision_mismatch"};
    }
    if (Date.now() >= Date.parse(offer.expiresAt)) return {reason:"offer_expired"};
    return {stage,localMatch:true,remoteChecked:false};
  }
  // These are local permissions, not credit balances. No grant is inferred
  // from a browser return, a link or an unrelated positive balance.
  approvedPack(id: string, pack: {id:string; priceCents:number; credits:number; currency:string}) {
    const offer = this.approvedOffer(id);
    return !!offer && !offer.receiptId && !this.latestPurchase(id) && pack.currency === "USD" &&
      pack.id === offer.packId && pack.credits === offer.credits && pack.priceCents === offer.priceCents;
  }
  canResumeOrder(order: CustomerPurchase) {
    if (!this.pilot) return true;
    const offer = this.approvedOffer(order.userId);
    return !!offer && !offer.receiptId && matchesQuote(offer,order) && this.latestPurchase(order.userId)?.id === order.id;
  }
  assertPurchaseOpen(id: string, packId: string, credits: unknown, priceCents: unknown) {
    if (!this.pilot) return;
    const offer = this.approvedOffer(id);
    if (!offer || offer.receiptId || this.latestPurchase(id) || offer.packId !== packId ||
        credits !== offer.credits || priceCents !== offer.priceCents) throw purchaseClosed();
  }
  private mayContinue(id: string, app: CustomerApp, stage: "edit" | "publish") {
    const permit = this.pilotLimits(id)?.continuation;
    return permit?.stage === stage && permit.state === "one" && app.userId === id &&
      permit.appId === app.id && permit.expectedJobId === app.jobId && app.appId === this.pilot?.offer?.appId;
  }
  assertBuildOpen(id: string, edit: boolean, app?: CustomerApp) {
    if (this.pilot && (edit ? !app || !this.mayContinue(id,app,"edit") : this.pilotLimits(id)?.build !== "one")) throw buildClosed();
  }
  assertPublishOpen(id?: string, app?: CustomerApp) {
    // Domain operations never supply a publication target.
    if (this.pilot && (!id || !app || !this.mayContinue(id,app,"publish"))) throw publishClosed();
  }
  // The provider adapter may only submit the exact reserved operation.
  // Never grant a second request based on an environment variable alone.
  agencyDispatchAllowed(id: string, stage: "edit" | "publish", appId: string, key: string, payload: string) {
    const offer = this.approvedOffer(id);
    if (!this.boundedAgency || offer?.stage !== stage || offer.appId !== appId) return false;
    const [app] = this.listApps(id);
    const receipt = app?.receipt;
    return app?.appId === appId && app.priorConfirmed?.jobId === offer.expectedJobId && !!app.operationToken &&
      (stage !== "publish" || this.matchesPublication(offer,appId,app.jobId,payload)) &&
      receipt?.kind === (stage === "publish" ? "deploy" : "edit") && receipt.teamId === offer.teamId &&
      receipt.bindingId === this.getCreator(id).binding?.id && receipt.payloadSha256 === payload &&
      this.pilotToken(id,stage) === this.pilotClaim(stage,id,app.id,receipt.bindingId,offer) && this.receiptKey(app) === key;
  }
  // Read only this creator's counters and the two public settings. Never load
  // drafts or return operator configuration for a limits refresh.
  private measuredLimits(id: string, day: string) {
    const row = this.db.prepare(`SELECT
      EXISTS(SELECT 1 FROM paused_creators WHERE user_id=?) AS paused,
      (SELECT COUNT(*) FROM customer_apps WHERE user_id=?) AS apps,
      COALESCE((SELECT builds FROM build_limits WHERE user_id=? AND day=?),0) AS builds,
      json_extract(data,'$.appLimit') AS appLimit, json_extract(data,'$.dailyLimit') AS dailyLimit
      FROM operator_settings WHERE singleton=1`).get(id,id,id,day)!;
    return {
      paused: Boolean(row.paused), apps: Number(row.apps), builds: Number(row.builds),
      appLimit: Math.min(MAX_WORKSPACE_APPS, Number(row.appLimit ?? DEFAULT_WORKSPACE_LIMITS.appLimit)),
      dailyLimit: Number(row.dailyLimit ?? DEFAULT_WORKSPACE_LIMITS.dailyLimit),
    };
  }
  workspaceLimits(id: string): WorkspaceLimits {
    const measured = new Date();
    const day = measured.toISOString().slice(0,10);
    measured.setUTCHours(24,0,0,0);
    return { ...this.measuredLimits(id, day), resetsAt: measured.toISOString(),
      ...(this.pilot && { supervised:this.pilotLimits(id) }) };
  }
  // Count local requests on their original UTC day, including unconfirmed
  // submissions. These counters are independent of credits and completed jobs.
  workspaceActivity(id: string) {
    const today = isoNow().slice(0, 10);
    const rows = this.db.prepare(`WITH RECURSIVE dates(day) AS (
        SELECT date(?, '-29 days')
        UNION ALL SELECT date(day, '+1 day') FROM dates WHERE day < ?
      )
      SELECT dates.day, COALESCE(b.builds, 0) AS requests FROM dates
      LEFT JOIN build_limits b ON b.user_id = ? AND b.day = dates.day
      ORDER BY dates.day`).all(today, today, id);
    let total = 0, activeDays = 0;
    const days = rows.map(({ day, requests }) => {
      if (typeof requests !== "number" || !Number.isSafeInteger(requests) || requests < 0 || !Number.isSafeInteger(total + requests)) {
        throw new PilotError(503, "activity_unavailable", "Build activity is unavailable. Try refreshing later.");
      }
      total += requests;
      if (requests > 0) activeDays++;
      return { date: String(day), requests };
    });
    return { days, total, activeDays };
  }
  private appTransaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  // One private, unbuilt quiz per creator. Legacy volumes and backups have no
  // draft table. Reads must never migrate them or create an empty workspace.
  quizDraft(userId: string): QuizDraft | null {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='customer_quiz_drafts'").get()) return null;
    const row = this.db.prepare("SELECT revision,encrypted FROM customer_quiz_drafts WHERE user_id=?").get(userId);
    if (!row) return null;
    const revision = String(row.revision);
    const encrypted = String(row.encrypted);
    // Require a full GCM tag. The underlying crypto API also accepts short ones.
    if (encrypted.length > 8192 || !/^v1\.[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]{22}==\.[A-Za-z0-9+/]+=*$/.test(encrypted)) {
      throw new Error("Invalid saved quiz.");
    }
    return { revision, campaign: decryptCustomerRecord<QuizDraft["campaign"]>(this.key, encrypted, draftScope(userId, revision)) };
  }
  assertQuizUpdateAllowed() {
    if (this.restoredPilot) throw new PilotError(403, "pilot_restored", "Template updates are closed on this restored copy.");
  }
  private checkQuizDraft(userId: string, expected: string | null, campaign: Personalization | null, replace = false) {
    const saved = this.quizDraft(userId);
    if ((saved?.revision ?? null) !== expected) throw draftChanged();
    if (replace) {
      // Only an explicit replacement may change versions. Repeat the review
      // checks under the same lock as the write, including the audience below.
      this.assertQuizUpdateAllowed();
      if (!saved || !campaign || saved.campaign.id !== campaign.id) throw draftChanged();
      if (campaign.version <= saved.campaign.version) {
        throw new PilotError(409, "stale_template", "Choose a newer version of your saved quiz.");
      }
    } else if (saved && campaign &&
        (saved.campaign.id !== campaign.id || saved.campaign.version !== campaign.version)) throw draftChanged();
    // A withdrawn quiz can still be discarded. Never copy the shared template
    // or its audience into the draft, or use an old version after reassignment.
    if (!campaign) return;
    const source = this.templates().find(t => t.id === campaign.id && t.version === campaign.version);
    if (!source || (source.recipients !== null && !source.recipients.includes(userId))) {
      throw new PilotError(409, "stale_template", "That template is no longer available in this version. Refresh your workspace.");
    }
    if (!campaign.question || (campaign.routes && campaign.routes.length !== source.choices.length)) {
      throw new PilotError(400, "invalid_campaign", "Check the question and the links for each answer.");
    }
  }
  changeQuizDraft(userId: string, expected: string | null, campaign: QuizDraft["campaign"] | null, replace = false): QuizDraft | null {
    return this.appTransaction(() => {
      this.assertActiveCreator(userId);
      this.checkQuizDraft(userId, expected, campaign, replace);
      if (!campaign) {
        if (expected !== null) this.db.prepare("DELETE FROM customer_quiz_drafts WHERE user_id=? AND revision=?").run(userId, expected);
        return null;
      }
      const revision = randomUUID();
      const encrypted = this.encrypt(campaign, draftScope(userId, revision));
      this.db.exec(`CREATE TABLE IF NOT EXISTS customer_quiz_drafts (
        user_id TEXT NOT NULL PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
        revision TEXT NOT NULL, encrypted TEXT NOT NULL CHECK(length(encrypted)<=8192)
      )`);
      this.db.prepare(`INSERT INTO customer_quiz_drafts(user_id,revision,encrypted) VALUES(?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,encrypted=excluded.encrypted`).run(userId,revision,encrypted);
      return {revision, campaign};
    });
  }
  appForBuildRequest(id: string, requestId: string): CustomerApp | undefined {
    const row = this.db.prepare(`SELECT a.id,a.data FROM customer_build_requests r
      JOIN customer_apps a ON a.user_id=r.user_id AND a.id=r.app_id
      WHERE r.user_id=? AND r.request_id=?`).get(id, requestId);
    if (!row) return;
    const app = JSON.parse(String(row.data)) as CustomerApp;
    if (app.id === row.id && app.userId === id && app.requestId === requestId) return app;
  }
  // A refusal can be lost on the way back to the browser too. The original
  // placeholder may now be gone, so retain only a scoped proof of refusal.
  // Undefined means unknown. Null specifically denotes a declined first build.
  declinedBuild(id: string, requestId: string): string | null | undefined {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='declined_builds'").get()) return;
    const row = this.db.prepare("SELECT local_app FROM declined_builds WHERE user_id=? AND request_hash=?")
      .get(id,hashCustomerToken(requestId));
    if (row) return row.local_app === null ? null : String(row.local_app);
  }
  assertNewBuildRequest(id: string, requestId: string) {
    if (this.declinedBuild(id,requestId) !== undefined ||
        this.db.prepare("SELECT 1 FROM customer_build_requests WHERE user_id=? AND request_id=?").get(id, requestId)) {
      throw new PilotError(409, "build_already_requested", "This build was already requested. Check the original request before starting another.");
    }
  }
  // Bind a distinct, encrypted upstream key to this exact local reservation.
  // The lock token and browser reference never go to the provider.
  private receiptIntent(userId:string, appId:string, token:string, intent:ReceiptIntent, day:string): SavedIntent {
    return {...intent,day,encryptedKey:this.encrypt(randomUUID(),operationReceiptScope(userId,appId,token,intent,day))};
  }
  receiptKey(app: CustomerApp) {
    const r=app.receipt;
    if (!r || !app.operationToken) return;
    return decryptCustomerRecord<string>(this.key,r.encryptedKey,operationReceiptScope(app.userId,app.id,app.operationToken,r,r.day));
  }
  // Reserve the request, lock, pending app and daily slot in one commit.
  // Unconfirmed submissions keep all four. No provider call runs in SQLite.
  // A first build uses the pilot's only slot. When the creator chooses a
  // different project, verify the save they agreed to leave behind. Keep
  // this reference out of the app, generation request and receipt.
  assertSetAsideDraft(id: string, revision?: string) {
    this.checkQuizDraft(id, revision ?? null, null);
  }
  reserveBuild(id: string, app: CustomerApp, previous?: CustomerApp, prepare?: (settings: Settings | null) => ReceiptIntent,
    setAsideDraftRevision?: string, tracker?: TrackerReference) {
    return this.appTransaction(() => {
      // An existing quiz normally edits its own copy even after withdrawal.
      // Advancing the copy requires a current share at this exact reservation.
      if (previous && app.campaign && (previous.campaign?.id !== app.campaign.id ||
          previous.campaign.version !== app.campaign.version)) {
        this.assertQuizUpdateAllowed();
        const next = app.campaign, prior = previous.campaign;
        const source = this.templates().find(t => t.id === next.id && t.version === next.version);
        if (!prior || prior.id !== next.id || next.version <= prior.version || app.userId !== id ||
            !source || (source.recipients !== null && !source.recipients.includes(id))) {
          throw new PilotError(409, "stale_template", "This template changed or is no longer shared. Refresh your workspace.");
        }
      }
      // Recheck the share under the same write lock as admission. The copy
      // keeps only its own brief and never follows changes to the library.
      if (tracker && (previous || !app.simulated || app.campaign || app.userId !== id ||
          !this.visibleTrackers(id).some(t => t.id === tracker.id && t.version === tracker.version))) {
        throw new PilotError(409, "stale_template", "This tracker changed or is no longer shared. Refresh the library before building.");
      }
      if (this.pilot) {
        // The dispatch slot is spent even on a later rejection, timeout or
        // UTC rollover. A failure before reservation rolls this transaction back.
        this.assertBuildOpen(id, !!previous || !!app.appId || id !== app.userId, previous);
        if (previous && (previous.id !== app.id || previous.appId !== app.appId)) throw buildClosed();
        if (this.boundedAgency && !prepare) throw buildClosed();
        if (!this.boundedAgency && !this.claimOperation(id, "supervised-build-v1")) throw buildClosed();
      }
      if (app.draftRevision !== undefined) {
        if (!app.draftRevision || previous || app.appId || !app.campaign) throw draftChanged();
        this.checkQuizDraft(id, app.draftRevision, app.campaign);
      } else if (this.pilot && !previous) {
        // A different tab may have saved, changed or discarded the quiz
        // during a payment or balance check. Refuse inside the write lock.
        this.assertSetAsideDraft(id, setAsideDraftRevision);
      }
      if (app.requestId) {
        this.assertNewBuildRequest(id, app.requestId);
        this.db.prepare("INSERT INTO customer_build_requests(user_id,request_id,app_id) VALUES(?,?,?)").run(id,app.requestId,app.id);
      }
      const lock = this.claimOperation(id, "app-write", !!prepare);
      if (!lock) throw new PilotError(409, "submission_unresolved", "An earlier submission needs reconciliation. No additional build was requested.");
      const current = this.getApp(id, app.id);
      if (JSON.stringify(current) !== JSON.stringify(previous) || current?.deployState === "queued") {
        throw new PilotError(409, "workspace_changed", "This workspace changed while the request was being prepared. Refresh before submitting again.");
      }
      const day = isoNow().slice(0,10);
      const limits = this.measuredLimits(id, day);
      if (limits.paused) throw creatorPaused();
      if (!current && limits.apps >= limits.appLimit) throw new PilotError(429,"workspace_app_limit","App limit reached. You can still edit existing apps.");
      const r = this.db.prepare(`INSERT INTO build_limits VALUES(?,?,1) ON CONFLICT(user_id,day)
        DO UPDATE SET builds=builds+1 WHERE builds < ?`).run(id,day,limits.dailyLimit);
      if (!r.changes) throw new PilotError(429,"daily_limit","Daily build limit reached. Try again after midnight UTC.");
      const {settings} = this.operatorSettings();
      const pending = { ...app, operationToken: lock, priorConfirmed: previous,
        receipt:prepare ? this.receiptIntent(id,app.id,lock,prepare(settings),day) : undefined };
      if (this.boundedAgency && !this.claimAgencyStage(previous ? "edit" : "build",id,pending)) throw buildClosed();
      this.saveApp(id, pending);
      return { day, settings, pending, lock };
    });
  }
  releaseBuild(id: string, day: string, pending: CustomerApp & {operationToken: string}) {
    this.appTransaction(() => {
      const previous = pending.priorConfirmed;
      const restored = previous ? this.compareAndSwapApp(id, pending, previous) : this.discardUnsubmittedApp(id, pending);
      if (!restored) throw new PilotError(409, "workspace_changed", "This app changed while the rejected request was being restored. Refresh its state.");
      if (pending.requestId && !this.db.prepare("DELETE FROM customer_build_requests WHERE user_id=? AND request_id=? AND app_id=?")
        .run(id,pending.requestId,pending.id).changes) throw new Error("Build request changed while restoring the app.");
      if (pending.receipt && pending.requestId) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS declined_builds (
          user_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE, request_hash TEXT NOT NULL,
          local_app TEXT, PRIMARY KEY(user_id,request_hash)
        )`);
        this.db.prepare("INSERT INTO declined_builds(user_id,request_hash,local_app) VALUES(?,?,?)")
          .run(id,hashCustomerToken(pending.requestId),previous?.id ?? null);
      }
      this.db.prepare("UPDATE build_limits SET builds=builds-1 WHERE user_id=? AND day=? AND builds>0").run(id,day);
      if (!this.releaseOperation(id, "app-write", pending.operationToken)) throw new Error("Build reservation changed.");
    });
  }
  reserveDeployment(id: string, app: CustomerApp, intent?:ReceiptIntent) {
    return this.appTransaction(() => {
      this.assertPublishOpen(id,app);
      const lock = this.claimOperation(id, "app-write", !!intent);
      if (!lock) throw new PilotError(409, "deployment_unresolved", "An earlier request needs reconciliation. No duplicate request was made.");
      const time = isoNow();
      const pending = { ...app, deployState: "queued" as const, deploymentId: undefined, publishedUrl: null,
        ...(intent && {receipt:this.receiptIntent(id,app.id,lock,intent,time.slice(0,10)),priorConfirmed:app}),
        deployIssue: undefined, publicationFailed: undefined, deploymentRequestedAt: time, operationToken: lock, updatedAt: time };
      if (this.boundedAgency && !this.claimAgencyStage("publish",id,pending)) throw publishClosed();
      if (!this.compareAndSwapApp(id, app, pending)) {
        throw new PilotError(409, "workspace_changed", "This app changed while publication was being prepared. Refresh before trying again.");
      }
      return pending;
    });
  }
  // Only the exact pending write may commit a receipt or restore a rejected
  // publication. A crash cannot leave a confirmed app with a hidden lock.
  finishAppWrite(id: string, pending: CustomerApp & {operationToken: string}, result: CustomerApp) {
    return this.appTransaction(() => {
      const next = { ...result, operationToken: undefined, priorConfirmed: undefined, receipt:undefined };
      delete next.draftRevision;
      if (!this.compareAndSwapApp(id, pending, next) || !this.releaseOperation(id, "app-write", pending.operationToken)) {
        throw new PilotError(502, "submission_unconfirmed", "This request may have been accepted. Check its original reference before submitting again.");
      }
      // Only confirmed replies (including scoped receipt recovery) bind
      // the next stage. Do not reopen spent slots on failures or restore.
      const stage = pending.receipt?.kind;
      if (this.boundedAgency && (stage === "build" || stage === "edit") &&
          next.submissionState === "confirmed" && next.appId && next.jobId && next.jobId !== pending.priorConfirmed?.jobId) {
        const token = this.pilotToken(id,stage);
        if (token && /^[a-f0-9]{64}$/.test(token)) {
          this.db.prepare("UPDATE customer_operations SET token=? WHERE user_id=? AND kind=? AND token=?")
            .run(this.acceptedClaim(token,next),id,"supervised-"+stage+"-v1",token);
        }
      }
      // A delayed receipt can race a later save or discard in another tab.
      // Only retire the exact revision used for this confirmed first build.
      if (pending.draftRevision && !pending.priorConfirmed && !pending.appId && next.submissionState === "confirmed") {
        this.db.prepare("DELETE FROM customer_quiz_drafts WHERE user_id=? AND revision=?").run(id, pending.draftRevision);
      }
      return next;
    });
  }
  close() { this.db.close(); this.host?.lease.close(); }
  private encrypt(value: unknown, aad: string): string {
    const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(".");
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
  upsertIdentity(identity: Pick<CustomerRecord,"issuer"|"subject"|"email"|"emailVerified"|"name">, startingGrants?: string[]): CustomerRecord {
    if (!identity.issuer || !identity.subject || identity.subject.length > 512) throw new Error("Invalid customer identity.");
    if (!startingGrants?.length || !identity.emailVerified || identity.issuer !== process.env.OPEN_OVERSKILL_OIDC_ISSUER) {
      return this.saveIdentity(identity);
    }
    // Serialize a first verified sign-in with audience edits and revocation.
    // A template never creates an account, a workspace or an invitation.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const slot = this.invitationRoster({subject:identity.subject,members:true})?.[0];
      if (slot && (!slot.grant || !startingGrants.includes(slot.grant))) {
        throw new PilotError(403,"hosted_access_denied","This invitation has changed. Start a fresh sign-in.");
      }
      const user = this.saveIdentity(identity);
      if (slot?.grant && !slot.memberId) {
        const pending = this.pendingRecipient(slot.ref,slot.grant);
        let changed = false;
        for (const {id,recipients} of this.templates()) {
          if (!recipients?.includes(pending)) continue;
          const bound = recipients.map(recipient => recipient === pending ? user.id : recipient);
          this.db.prepare("UPDATE operator_templates SET recipients=? WHERE id=?").run(JSON.stringify(bound),id);
          changed = true;
        }
        // Reject an old admin form, but keep the quiz version a peer is using.
        if (changed) this.db.exec("UPDATE operator_settings SET revision=revision+1 WHERE singleton=1");
      }
      this.db.exec("COMMIT");
      return user;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  private saveIdentity(identity: Pick<CustomerRecord,"issuer"|"subject"|"email"|"emailVerified"|"name">): CustomerRecord {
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
    return this.getSessionByHash(hashCustomerToken(token), now);
  }
  getSessionByHash(hash: string, now = Date.now()): CustomerSession | undefined {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return;
    const row = this.db.prepare("SELECT user_id,expires_at FROM customer_sessions WHERE token_hash=? AND expires_at > ?").get(hash, now);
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
    return row ? decryptCustomerRecord<OidcAttempt>(this.key, String(row.encrypted), `oidc:${stateHash}`) : undefined;
  }
  getCreator(userId: string): CustomerCreator {
    const row = this.db.prepare("SELECT * FROM customer_creators WHERE user_id=?").get(userId);
    if (!row) return { state: "unprovisioned", updatedAt: isoNow() };
    const data = row.encrypted ? decryptCustomerRecord<Omit<CustomerCreator, "state" | "updatedAt">>(this.key, String(row.encrypted), `creator:${userId}`) : {};
    return { ...data, state: row.state as CreatorState, updatedAt: String(row.updated_at) };
  }
  claimProvisioning(userId: string): boolean {
    const result = this.db.prepare("INSERT OR IGNORE INTO customer_creators(user_id,state,updated_at) VALUES(?,'provisioning',?)").run(userId, isoNow());
    // Existing failed/ambiguous attempts need explicit reconciliation, never blind retry.
    return Number(result.changes) === 1;
  }
  releaseProvisioning(userId: string): void {
    // Only a known preflight failure or confirmed refusal before creation can release a pristine claim.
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
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const saved = this.db.prepare("UPDATE customer_creators SET state='recovery_required', encrypted=?,updated_at=? WHERE user_id=? AND state=? AND updated_at=?")
        .run(this.encrypt({binding,provisioned},`creator:${userId}`),isoNow(),userId,prior.state,prior.updatedAt);
      if (!saved.changes) throw new PilotError(409,"binding_changed","Refresh before checking workspace access.");
      // An older confirmation must never rotate the newly located binding.
      this.db.exec("UPDATE operator_settings SET revision=revision+1 WHERE singleton=1");
      this.clearLookupRequirement(userId);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  needsLookup(userId: string) {
    return !!this.db.prepare("SELECT 1 FROM customer_operations WHERE user_id=? AND kind='credential-review'").get(userId);
  }
  clearLookupRequirement(userId: string) {
    this.db.prepare("DELETE FROM customer_operations WHERE user_id=? AND kind='credential-review'").run(userId);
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
    if (expected.userId !== userId || expected.appId || (expected.submissionState !== "pending" &&
      !(expected.submissionState === "unknown" && expected.receipt?.kind === "build"))) {
      throw new Error("Only a refused new build can be discarded.");
    }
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
  claimOperation(userId: string, kind: string, receiptBacked = false): string | null {
    // Keep the receipt requirement recognizable even if app JSON is damaged.
    const token = (receiptBacked ? "receipt-v1:" : "") + randomUUID();
    const result = this.db.prepare("INSERT OR IGNORE INTO customer_operations(user_id,kind,token,created_at) VALUES(?,?,?,?)").run(userId, kind, token, isoNow());
    return Number(result.changes) === 1 ? token : null;
  }
  releaseOperation(userId: string, kind: string, token: string) {
    return this.db.prepare("DELETE FROM customer_operations WHERE user_id=? AND kind=? AND token=?").run(userId, kind, token).changes === 1;
  }
  getPurchase(userId: string, id: string): CustomerPurchase | undefined {
    const row = this.db.prepare("SELECT data FROM customer_purchases WHERE user_id=? AND id=?").get(userId, id);
    return row ? JSON.parse(String(row.data)) as CustomerPurchase : undefined;
  }
  latestPurchase(userId: string): CustomerPurchase | undefined {
    // Two orders can share a millisecond. Break ties by insertion, never a random UUID.
    const row = this.db.prepare("SELECT data FROM customer_purchases WHERE user_id=? ORDER BY active DESC,created_at DESC,rowid DESC LIMIT 1").get(userId);
    return row ? JSON.parse(String(row.data)) as CustomerPurchase : undefined;
  }
  earlierPurchases(userId: string, latestId: string, before: string | null, limit: number): CustomerPurchase[] {
    return this.db.prepare(`SELECT data FROM customer_purchases
      WHERE user_id=? AND active=0 AND id<>? AND json_extract(data,'$.checkoutState')='resolved'
      AND (? IS NULL OR (created_at,rowid)<(SELECT created_at,rowid FROM customer_purchases WHERE user_id=? AND id=?))
      ORDER BY created_at DESC,rowid DESC LIMIT ?`).all(userId, latestId, before, userId, before, limit)
      .map(row => JSON.parse(String(row.data)) as CustomerPurchase);
  }
  beginPurchase(purchase: CustomerPurchase): boolean {
    if (purchase.checkoutState !== "submitting" || purchase.coreId || purchase.purchaseStatus || purchase.creditsGranted || purchase.checkoutUrl) throw new Error("A purchase must begin without a provider receipt.");
    if (this.pilot) return this.appTransaction(() => {
      this.assertPurchaseOpen(purchase.userId, purchase.packId, purchase.credits, purchase.priceCents);
      // A closed, rejected or refunded order still counts. Do not reuse the
      // ordinary partial unique index, which only covers outstanding orders.
      if (purchase.currency !== "USD" || this.db.prepare("SELECT 1 FROM customer_purchases LIMIT 1").get()) throw purchaseClosed();
      return this.insertPurchase(purchase);
    });
    return this.insertPurchase(purchase);
  }
  private insertPurchase(purchase: CustomerPurchase) {
    const result = this.db.prepare("INSERT OR IGNORE INTO customer_purchases(user_id,id,active,data,created_at) VALUES(?,?,1,?,?)").run(purchase.userId, purchase.id, JSON.stringify(purchase), purchase.createdAt);
    return Number(result.changes) === 1;
  }
  reconcilePurchase(expected: CustomerPurchase, next: CustomerPurchase, merge: (current: CustomerPurchase) => CustomerPurchase) {
    if (this.savePurchase(expected, next)) return next;
    // Lock only for the local conflict check. All provider reads have finished.
    return this.appTransaction(() => {
      const current = this.getPurchase(expected.userId, expected.id);
      if (!current) throw new Error("Missing purchase record.");
      if (current.credits !== next.credits || current.priceCents !== next.priceCents ||
          current.currency !== next.currency) return current;
      const resolved = merge(current);
      if (resolved === current) return current;
      if (!this.savePurchase(current, resolved)) throw new Error("Purchase changed during reconciliation.");
      return resolved;
    });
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
  requireHostedSupervision();
  const mode = ["0", "false"].includes((process.env.OVERSKILL_MOCK || "1").toLowerCase()) ? "live" : "demo";
  const directory = process.env.OPEN_OVERSKILL_DATA_DIR || resolve(process.cwd(), ".data");
  // Key changes create a new handle and fail decryption rather than silently reusing an old key.
  // Never reuse a cached handle across the managed/direct boundary or an
  // administrator change. Reopen and verify the signed installation marker.
  const roster = process.env.OPEN_OVERSKILL_HOSTED === "1" ? hostedRoster() : undefined;
  const access = !roster ? "local" : roster.clients ? "managed-" + hashCustomerToken(roster.admin) : "direct";
  const hosted = roster ? hostedConfiguration() : undefined;
  const scope = hosted?.supervised || hosted?.draftZone ? hashCustomerToken(JSON.stringify(hosted)) : hosted?.partnerSlug ?? "";
  const identity = `${directory}:${mode}:${access}:${scope}:${hashCustomerToken(process.env.OPEN_OVERSKILL_ENCRYPTION_KEY || "local-demo")}`;
  const stores = registry.__openOverskillCustomers ??= new Map();
  if (!stores.has(identity)) stores.set(identity, new CustomerStore(directory, mode));
  const store = stores.get(identity)!;
  if (mode === "live") store.checkInstallation(process.env.OPEN_OVERSKILL_PARENT_TEAM_ID || "", process.env.OPEN_OVERSKILL_OIDC_ISSUER || "");
  return store;
}
