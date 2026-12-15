// Pure customer configuration checks shared by runtime code and read-only doctor.
// No discovery, database, filesystem, credential creation or provider calls.
import { createDecipheriv, createHmac } from "node:crypto";
import { isLoopback, livePartnerSlug, PilotError, requireLiveConfiguration } from "./pilot-security";

type CustomerEnvironment = Record<string, string | undefined>;

export const requiredCustomerTables = [
  "customers", "operator_installation", "operator_settings", "operator_templates", "operator_changes",
  "paused_creators", "build_limits", "customer_sessions", "renewal_grants", "oidc_attempts",
  "customer_creators", "customer_apps", "customer_operations", "customer_purchases",
];

export const customerMode = (env: CustomerEnvironment = process.env): "demo" | "live" =>
  ["0", "false"].includes((env.OVERSKILL_MOCK || "1").toLowerCase()) ? "live" : "demo";

const agencyPilotConfigured = (env: CustomerEnvironment) =>
  env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER !== undefined || env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER !== undefined;

export function customerOrigin(env: CustomerEnvironment = process.env): URL {
  if ((env.OPEN_OVERSKILL_DRAFT_ZONE !== undefined || agencyPilotConfigured(env)) &&
      (env.OPEN_OVERSKILL_HOSTED !== "1" || customerMode(env) !== "live"))
    throw new PilotError(503, "hosted_live_required", "Private drafts require a dedicated hosted installation.");
  let url: URL;
  try { url = new URL(env.OPEN_OVERSKILL_ORIGIN || "http://127.0.0.1:3577"); }
  catch { throw new PilotError(503, "customer_origin_invalid", "Configure a valid customer application origin."); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || !["http:", "https:"].includes(url.protocol)) throw new PilotError(503, "customer_origin_invalid", "Configure an origin without a path, credentials, or query.");
  if (!isLoopback(url.hostname) && (url.protocol !== "https:" || env.OPEN_OVERSKILL_HOSTED !== "1")) throw new PilotError(503, "hosted_auth_not_enabled", "Hosted customer authentication requires HTTPS and explicit configuration.");
  if (customerMode(env) === "demo" && !isLoopback(url.hostname)) throw new PilotError(503, "demo_is_local_only", "Simulated accounts are available only on loopback.");
  return url;
}

export function customerOidcSettings(env: CustomerEnvironment = process.env) {
  if (customerMode(env) !== "live") throw new PilotError(404, "login_unavailable", "Use a simulated account in local demo mode.");
  const issuerValue = env.OPEN_OVERSKILL_OIDC_ISSUER; const clientId = env.OPEN_OVERSKILL_OIDC_CLIENT_ID;
  if (!issuerValue || !clientId || !env.OPEN_OVERSKILL_ENCRYPTION_KEY) throw new PilotError(503, "oidc_not_configured", "Configure customer identity before enabling sign in.");
  let issuer: URL;
  try { issuer = new URL(issuerValue); } catch { throw new PilotError(503, "oidc_not_configured", "Configure a valid HTTPS identity issuer."); }
  if (issuer.protocol !== "https:" || issuer.username || issuer.password || issuer.search || issuer.hash) throw new PilotError(503, "oidc_not_configured", "Configure a valid HTTPS identity issuer.");
  return { issuer, issuerValue, clientId, secret: env.OPEN_OVERSKILL_OIDC_CLIENT_SECRET };
}

export function parseCustomerEncryptionKey(configured: string): Buffer {
  const key = Buffer.from(configured, "base64");
  if (key.length !== 32 || key.toString("base64") !== configured) throw new Error("OPEN_OVERSKILL_ENCRYPTION_KEY must be exactly 32 random bytes encoded as base64.");
  return key;
}

// The first hosted pilot admits at most two named creators. These are OIDC
// subjects at a single issuer. Neither email nor a client-supplied role suffices.
interface NamedClient { subject: string; label: string }
export function hostedRoster(env: CustomerEnvironment = process.env) {
  const valid = (value: unknown): value is string => typeof value === "string" &&
    value.length > 0 && value.length <= 512 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
  const invalid = (): never => {
    throw new PilotError(503, "invalid_hosted_subjects", "Configure a separate administrator and one or two approved creators. Use distinct client names for managed invitations.");
  };
  const named = (value: unknown): value is NamedClient => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const row = value as Record<string, unknown>;
    return Object.keys(row).length === 2 && Object.hasOwn(row,"subject") && Object.hasOwn(row,"label") &&
      valid(row.subject) && valid(row.label) && row.label.length <= 64 &&
      /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’.,()_-]*$/u.test(row.label);
  };
  let rows: unknown;
  try { rows = JSON.parse(env.OPEN_OVERSKILL_CREATOR_SUBJECTS || ""); } catch { invalid(); }
  const admin = env.OPEN_OVERSKILL_ADMIN_SUBJECT;
  if (!valid(admin) || !Array.isArray(rows) || rows.length < 1 || rows.length > 2) return invalid();
  // A bare subject remains an exact pre-issued invitation. A managed installation
  // accepts only named entries. Mixing the two could grant access accidentally.
  const clients = rows.every(named) ? rows : undefined;
  const subjects = clients ? clients.map(c => c.subject) : rows.every(valid) ? rows : invalid();
  if (new Set(subjects).size !== subjects.length || subjects.includes(admin)) return invalid();
  if (clients) {
    const labels = clients.map(c => c.label.normalize("NFKC").replace(/ +/g," ").toLowerCase());
    if (new Set(labels).size !== labels.length || clients.some(c => subjects.includes(c.label) || c.label === admin)) return invalid();
  }
  return { admin, subjects, clients };
}

export function hostedSubjects(env: CustomerEnvironment = process.env): string[] {
  return hostedRoster(env).subjects;
}

export type SupervisedOffer = {
  teamId: number; packId: string; credits: number; priceCents: number; expiresAt: string; receiptId?: string;
  stage?: "edit" | "publish"; appId?: string; expectedJobId?: string; previewReviewed?: true;
  expectedPreviewVerificationId?: number; expectedSourceDigest?: string;
};
export type SupervisedPilot = { buyer: string; subjects: string[]; offer?: SupervisedOffer; agency?: true };

// Only the host can designate the buyer. First let both clients sign in and
// discover the buyer's actual quote. Approval of a USD pack and permission to
// build with a specific receipt are separate, expiring stages on that volume.
function supervisedPilot(env: CustomerEnvironment, clients: NamedClient[] | undefined, team: string): SupervisedPilot | undefined {
  const agency = agencyPilotConfigured(env);
  const buyer = agency ? env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER : env.OPEN_OVERSKILL_SUPERVISED_BUYER;
  const raw = agency ? env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER : env.OPEN_OVERSKILL_SUPERVISED_OFFER;
  if (buyer === undefined && raw === undefined) return undefined;
  const invalid = (): never => { throw new PilotError(503, "invalid_supervised_pilot", "Check the supervised pilot configuration."); };
  if (agency) {
    if (Object.keys(env).some(key => key.startsWith("OPEN_OVERSKILL_SUPERVISED_") && env[key] !== undefined) ||
        env.OPEN_OVERSKILL_OPERATION_RECEIPTS !== "1" || !env.OPEN_OVERSKILL_DRAFT_ZONE) return invalid();
  } else if ((env.OPEN_OVERSKILL_OPERATION_RECEIPTS ?? "0") !== "0") return invalid();
  if (!buyer || clients?.length !== 2 || !clients.some(c => c.subject === buyer) ||
      env.OPEN_OVERSKILL_LITE_PILOT !== "1" || (env.OPEN_OVERSKILL_APP_DOMAINS ?? "0") !== "0") return invalid();
  const pilot: SupervisedPilot = { buyer, subjects: clients.map(c => c.subject).sort() };
  if (agency) pilot.agency = true;
  if (raw === undefined) return pilot;
  if (!raw || raw.length > (agency ? 768 : 512)) return invalid();
  let offer: SupervisedOffer;
  try { offer = JSON.parse(raw); } catch { return invalid(); }
  // Compact, round-trippable JSON also rejects duplicate fields and lossy
  // numeric spellings. An expired approval remains readable for support.
  const publication = ["expectedPreviewVerificationId", "expectedSourceDigest"];
  const continuation = ["stage", "appId", "expectedJobId", "previewReviewed", ...publication];
  if (!offer || typeof offer !== "object" || Array.isArray(offer) || JSON.stringify(offer) !== raw ||
      Object.keys(offer).some(k => !["teamId", "packId", "credits", "priceCents", "expiresAt", "receiptId", ...continuation].includes(k)) ||
      ![offer.teamId, offer.credits, offer.priceCents].every(n => Number.isSafeInteger(n) && n > 0) ||
      offer.teamId === Number(team) || typeof offer.packId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(offer.packId) ||
      typeof offer.expiresAt !== "string" || offer.expiresAt.length !== 24 ||
      !Number.isFinite(Date.parse(offer.expiresAt)) || new Date(offer.expiresAt).toISOString() !== offer.expiresAt ||
      (offer.receiptId !== undefined && (typeof offer.receiptId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(offer.receiptId)))) return invalid();
  if (continuation.some(k => Object.hasOwn(offer,k))) {
    if (!agency || !offer.receiptId || (offer.stage !== "edit" && offer.stage !== "publish") ||
        offer.previewReviewed !== true || typeof offer.appId !== "string" ||
        !/^[a-z0-9](?:[a-z0-9-]{0,53}[a-z0-9])?$/i.test(offer.appId) ||
        typeof offer.expectedJobId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(offer.expectedJobId)) return invalid();
    if (offer.stage === "publish") {
      const {expectedPreviewVerificationId:id, expectedSourceDigest:digest} = offer;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 ||
          typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return invalid();
    } else if (publication.some(k => Object.hasOwn(offer,k))) return invalid();
  }
  return { ...pilot, offer };
}

// Both the server and the installer must match the partner key to the
// configured workspace. An entitled plan alone does not activate onboarding.
export function operatorAccessState(info: Record<string, unknown>, expected: string) {
  if (info?.version !== 1 || !Number.isSafeInteger(info.team_id) || String(info.team_id) !== expected) return null;
  const plan = info.plan === "ultra" || info.plan === "enterprise" ? info.plan : null;
  const {status} = info;
  if (status === "active" && plan && info.entitled === true && info.provisioning_enabled === true)
    return {status, plan};
  if (status === "approval_required" && plan && info.entitled === true && info.provisioning_enabled === false)
    return {status, plan, nextAction:"wait_for_activation"};
  if (status === "contact_sales" && info.plan === null && info.entitled === false) {
    // Admin can show the exact link supplied by Core. Setup only reports a
    // next step. Never turn a missing or legacy link into an offer.
    const upgradeUrl = info.upgrade_url;
    if (upgradeUrl === "https://www.overskill.com/account/billing")
      return {status, plan, upgradeUrl, nextAction:"review_billing"};
    if (upgradeUrl === `https://www.overskill.com/account/billing/white_label/${expected}`)
      return {status, plan, upgradeUrl, nextAction:"confirm_ultra_with_sales"};
    return {status, plan, nextAction:"confirm_workspace_with_sales"};
  }
  return null;
}

export function hostedConfiguration(env: CustomerEnvironment = process.env) {
  const refuse = (code: string): never => { throw new PilotError(503, code, "Check the hosted pilot configuration."); };
  if (env.OPEN_OVERSKILL_HOSTED !== "1" || customerMode(env) !== "live") refuse("hosted_live_required");
  requireLiveConfiguration(env as NodeJS.ProcessEnv);
  if (env.OVERSKILL_API_BASE !== "https://www.overskill.com") refuse("hosted_api_origin_invalid");
  const origin = customerOrigin(env);
  const dnsName = (host: string) => host.length <= 253 && host.includes(".") && !host.endsWith(".localhost") &&
    /[a-z]$/i.test(host) && host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
  if (origin.protocol !== "https:" || origin.origin !== env.OPEN_OVERSKILL_ORIGIN || !dnsName(origin.hostname) ||
      ["openoverskill.com", "www.openoverskill.com", "overskill.com", "www.overskill.com"].includes(origin.hostname))
    refuse("hosted_origin_invalid");
  if (env.OVERSKILL_PARTNER_EMBED_ORIGINS !== origin.origin) refuse("hosted_preview_origin_invalid");
  const partnerSlug = livePartnerSlug(env) ?? refuse("hosted_attribution_invalid");
  const { issuer, issuerValue, clientId } = customerOidcSettings(env);
  if (!dnsName(issuer.hostname) || issuer.hostname === origin.hostname || issuerValue !== issuerValue.trim() ||
      clientId !== clientId.trim() || /[\u0000-\u001f\u007f]/.test(issuerValue + clientId)) refuse("hosted_oidc_invalid");
  const team = env.OPEN_OVERSKILL_PARENT_TEAM_ID || "";
  if (!/^[1-9]\d*$/.test(team) || !Number.isSafeInteger(Number(team))) refuse("hosted_parent_invalid");
  const { admin, clients } = hostedRoster(env);
  const supervised = supervisedPilot(env, clients, team);
  const draftZone = env.OPEN_OVERSKILL_DRAFT_ZONE;
  if (draftZone !== undefined) {
    // One dedicated sibling of the builder, with room for d-<32 hex> and
    // the dot. Neither the builder nor the identity provider may be a draft.
    const parent = (host: string) => host.slice(host.indexOf(".") + 1);
    if (!clients || (supervised && !supervised.agency) || env.OPEN_OVERSKILL_OPERATION_RECEIPTS !== "1" ||
        !dnsName(draftZone) || draftZone !== draftZone.toLowerCase() || draftZone.length + 35 > 253 ||
        !URL.canParse(`https://${draftZone}`) ||
        !parent(origin.hostname).includes(".") || parent(draftZone) !== parent(origin.hostname) ||
        draftZone === origin.hostname || draftZone === issuer.hostname || issuer.hostname.endsWith("." + draftZone))
      refuse("hosted_draft_zone_invalid");
  }
  parseCustomerEncryptionKey(env.OPEN_OVERSKILL_ENCRYPTION_KEY!);
  return { origin, issuerValue, clientId, team, partnerSlug, ...(clients ? { managedAdmin: admin } : {}),
    ...(supervised ? { supervised } : {}), ...(draftZone ? { draftZone } : {}) };
}

// Managed invitations and private drafts also work on ordinary installations.
// Check the host's intended mode before the first write pins the buyer and roster.
export function agencyPilotSetup(config: ReturnType<typeof hostedConfiguration>) {
  if (!config.supervised?.agency)
    throw new PilotError(503, "agency_pilot_required", "Configure the supervised agency buyer before initializing.");
  if (config.supervised.offer)
    throw new PilotError(503, "agency_pilot_offer_must_be_unset", "Remove the offer before the first installation.");
  return { agencyPilot: true, offerConfigured: false } as const;
}

// An archive cannot pass the runtime check. The old format is used only to
// authenticate a pre-attribution upgrade and to keep invitation references stable.
export function hostedVolumeSignature(key: Buffer, config: ReturnType<typeof hostedConfiguration>, archive = false, legacyUnpinned = false) {
  return createHmac("sha256", key).update(JSON.stringify([
    archive ? "open-overskill/archive/v1" : "open-overskill/hosted/v1",
    config.origin.origin, config.team, config.issuerValue, config.clientId,
    // Older releases and bare subject configurations cannot open a managed
    // volume. They would otherwise treat a removed client as pre-approved.
    ...(config.managedAdmin ? ["managed-invitations/v1", config.managedAdmin] : []),
    ...(legacyUnpinned ? [] : ["app-attribution/v1", config.partnerSlug]),
    // Pin both client identities and their roles across restart and restore.
    // Offer changes never grant authority over another roster's data.
    ...(config.supervised ? [config.supervised.agency ? "agency-pilot/v1" : "supervised-buyer/v1",
      config.supervised.buyer, config.supervised.subjects] : []),
    ...(config.draftZone ? ["private-drafts/v1", config.draftZone] : []),
  ])).digest("hex");
}

// The same authenticated context is required when checking an offline copy.
export function operationReceiptScope(userId: string, appId: string, token: string,
  r: { bindingId: number; teamId: number; kind: string; payloadSha256: string }, day: string): string {
  return JSON.stringify(["operation-v1", userId, appId, token, r.bindingId, r.teamId, r.kind, r.payloadSha256, day]);
}

// The offline restore check must authenticate records without opening a writable store.
export function decryptCustomerRecord<T>(key: Buffer, value: string, aad: string): T {
  const [version, iv, tag, encrypted] = value.split(".");
  if (version !== "v1" || !iv || !tag || !encrypted) throw new Error("Invalid encrypted customer record.");
  const cipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  cipher.setAAD(Buffer.from(aad)); cipher.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(encrypted, "base64")), cipher.final()]).toString("utf8")) as T;
}
