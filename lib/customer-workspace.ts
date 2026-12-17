import { createHash, randomUUID } from "node:crypto";
import { requireCustomer, publicCustomer, hasRenewalGrant } from "./customer-auth";
import { getCustomerStore, type CustomerRecord, type CustomerApp, type CustomerPurchase, type TrackerReference } from "./customer-store";
import { acceptCreatorProvision, requireCurrentCreatorCredential, creatorCredentialExpiry } from "./creator-provisioning";
import { checkCreatorWrite, creatorBuilderAccess, isOperator, trackerReference, type BuilderAccess } from "./operator";
import { builderConfig } from "./builder-config";
import { parseTracker, trackerPreview, trackerStart } from "./tracker-demo";
import { demoResponse, exampleBuild, examplePreview } from "./example-preview";
import { buildBrief, campaignRequestText, quizBrief, quizHistory, personalization, quizDraftPersonalization, visibleTemplate, type Personalization } from "./campaigns";
import { campaignPreview } from "./campaign-preview";
import { draftFile, type DraftRevision, type PublicationWindow } from "./draft-origin";
import { consistentRefusal, generationBody, matchesBinding, payloadHash, receiptsEnabled, resolveOperation, trackedDeployBody, type DeploymentBody, type OperationKind, type ReceiptIntent } from "./operation-receipt";
import { isPracticeAddress, sameQuizOutput, sampleButtonConflict, type CampaignTemplate, type Settings } from "./white-label";
import { creatorCreditTeamId, normalizeCreditAccountUsage, readCreditAccountSnapshot, workspaceFundingState } from "./credit-account";
import { PilotError, livePartnerSlug, inputString, redactSecrets, requireLiveConfiguration, type PilotSession } from "./pilot-security";
import { config, getApp, getOperationReceipt, deployTracked, generate, getCreatorPackCapability, getCreatorUsage, getDeploymentStatus, getMessages, getStatus, getUsage, provisionCreator, renewalSupported, renewExpiredKey } from "./overskill";
import type { AppSummary, ChatMessage, StatusResponse } from "./types";
import type { AppDeploymentStatus } from "./overskill";

const now = () => new Date().toISOString();
const text = (value: unknown, max = 20_000) => typeof value === "string" ? value.slice(0, max) : null;
const states = new Set(["queued", "processing", "completed", "failed", "cancelled"]);
function safeUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^\/[^/\\]/.test(value) && !value.includes("\\")) return value;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

const privateDrafts = () => Boolean(process.env.OPEN_OVERSKILL_DRAFT_ZONE);
// Old records and provider progress messages can still contain a direct URL.
// A private draft is opened only through the browser handoff.
function hideDraftOrigins<T>(value:T):T {
  if (!privateDrafts()) return value;
  return JSON.parse(JSON.stringify(value, (_key,item) => typeof item === "string"
    ? item.replace(/(?:https?:\/\/)?(?:staging-)?preview-[a-z0-9-]+\.overskill\.app\b[^\s"'<>]*/gi, "[private draft]")
    : item));
}

function appSummary(value: AppSummary | null): AppSummary | null {
  if (!value || typeof value.id !== "string") return null;
  return { id: value.id, name: text(value.name, 200) || "Your app", status: text(value.status, 60) || "unknown",
    preview_url: privateDrafts() ? null : safeUrl(value.preview_url), updated_at: text(value.updated_at, 60) || undefined };
}

// A tracked request and its worker attempt are separate rows. The app's
// general production URL can still belong to the previously published draft.
export function verifiedPublication(app: Pick<CustomerApp, "appId" | "deploymentId" | "previousDeploymentId">, info: AppDeploymentStatus | undefined): string | null {
  const receipt = info?.deployment;
  if (!receipt || info.app_id !== app.appId || !Number.isSafeInteger(receipt.id) ||
      receipt.id !== app.deploymentId || receipt.id <= (app.previousDeploymentId ?? 0) ||
      receipt.environment !== "production" || receipt.status !== "deployed" ||
      typeof receipt.attempt_id !== "number" || !Number.isSafeInteger(receipt.attempt_id) || receipt.attempt_id <= receipt.id ||
      typeof receipt.deployed_at !== "string" || !Number.isFinite(Date.parse(receipt.deployed_at)) ||
      typeof receipt.production_url !== "string" || receipt.production_url !== info.urls?.production) return null;
  const url = safeUrl(receipt.production_url);
  return url?.startsWith("https://") ? url : null;
}

function checkedStatus(value: StatusResponse, appId: string, jobId: string): StatusResponse {
  if (value?.app_id !== appId || value.job_id !== jobId || !states.has(value?.status) || (value.app && value.app.id !== appId)) {
    throw new PilotError(502, "workspace_response_mismatch", "The service returned an unexpected app. Refresh to check its state.");
  }
  return { job_id: text(value.job_id, 160), app_id: appId, status: value.status,
    progress: typeof value.progress === "number" && Number.isFinite(value.progress) ? Math.max(0, Math.min(100, value.progress)) : 0,
    message: text(value.message), app: appSummary(value.app), started_at: text(value.started_at, 60), completed_at: text(value.completed_at, 60) };
}

function checkedMessages(messages: ChatMessage[], secrets: string[]): ChatMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages.slice(-100).filter(m => m && Number.isSafeInteger(m.id)).map(m => ({
    id: m.id, role: text(m.role, 40) || "assistant", status: text(m.status, 60), thinking_status: text(m.thinking_status, 60),
    content: redactSecrets(text(m.content, 60_000) || "", secrets) as string,
    flow: [], created_at: text(m.created_at, 60), updated_at: text(m.updated_at, 60),
  }));
}

// This identifies the exact publication shown in a tab. It never grants access
// or supplies a redirect destination. Reopening a restored copy keeps the same
// reference, while even a new job on an unchanged URL has a different one.
function publicationRef(app: CustomerApp) {
  if (app.simulated || app.deployState !== "published" || !app.publishedUrl || !app.deploymentId ||
    !app.jobId || !app.appId || app.deployIssue || app.operationToken) return;
  return createHash("sha256").update(JSON.stringify([
    app.userId, app.id, app.appId, app.jobId, app.deploymentId, app.publishedUrl,
  ])).digest("hex");
}

export function publicWorkspaceApp(app: CustomerApp) {
  const { campaign } = app;
  // A failed edit may still carry the app's previous preview address.
  const hidePreview = privateDrafts() || app.status?.status === "failed" || app.status?.status === "cancelled";
  const messages = campaign ? app.messages.map(message =>
    message.role === "user" && message.content
      ? { ...message, content: campaignRequestText(message.content, campaign, app.quizBriefs, message.id) }
      : message) : app.messages;
  const payload = { id: app.id, name: app.name, prompt: app.prompt, jobId: app.jobId,
    ...(app.simulated && app.demoExample?.id === "tracker" && {tracker:true as const}),
    ...(app.campaign ? { campaign: app.campaign } : {}),
    ...(privateDrafts() ? {privatePreview:true} : {}),
    status: hidePreview && app.status?.app ? {...app.status,app:{...app.status.app,preview_url:null}} : app.status,
    messages, publishedUrl: privateDrafts() && app.publishedUrl && hideDraftOrigins(app.publishedUrl)!==app.publishedUrl
      ? null : app.publishedUrl, deployState: app.deployState, deployIssue: app.deployIssue,
    ...(app.deployState === "published" && {publicationRef:publicationRef(app)}),
    ...(app.deployState === "queued" && app.deployIssue && app.publicationFailed && {publicationFailed:true as const}),
    ...(app.deployState === "idle" && (app.previousDeploymentId ||
      (app.simulated && app.demoPublication && app.demoPublication.jobId !== app.jobId)) ? {unpublishedChanges: true} : {}),
    createdAt: app.createdAt, updatedAt: app.updatedAt, simulated: app.simulated,
    submissionState: app.submissionState || "confirmed",
    ...(app.operationToken && !app.simulated && app.receipt && receiptsEnabled() ? {receiptCheck:app.receipt.kind} : {}),
    ...(app.submissionState === "unknown" || app.submissionState === "pending" ? { attention: "The last submission is unconfirmed. It may have reached Overskill. Reconcile it before starting another build." } : {}),
    ...(app.deployState === "queued" && !app.deploymentId && !app.simulated ? { attention: "The publication request is unconfirmed. It may have reached Overskill. No automatic retry will be made." } : {}),
  };
  return redactSecrets(hideDraftOrigins(payload), [process.env.OVERSKILL_PARTNER_API_KEY || "", getCustomerStore().getCreator(app.userId).key || ""]) as typeof payload;
}

const restoredSetupMessage = "Workspace creation is closed on this restored copy. Ask your agency to check your original account.";

export function workspaceSession(user: CustomerRecord): PilotSession {
  const db = getCustomerStore();
  const creator = db.getCreator(user.id);
  if (creator.state !== "ready" || !creator.key || !creator.provisioned) {
    throw new PilotError(409, "workspace_required", db.restoredPilot ? restoredSetupMessage :
      creator.state === "unprovisioned" ? "Set up your workspace first." : "Workspace setup needs reconciliation before it can continue.");
  }
  if (user.mode === "live") requireCurrentCreatorCredential(creator.provisioned);
  const apps = db.listApps(user.id);
  return { id: user.id, expiresAt: Number.MAX_SAFE_INTEGER, mode: user.mode, tokenHash: "",
    creatorKey: creator.key, creatorBinding: creator.binding, provisioned: creator.provisioned,
    apps: new Set(apps.map(a => a.appId).filter(Boolean)), jobs: new Set(apps.map(a => a.jobId).filter((id): id is string => !!id)) };
}

// A freshly loaded session verifies the deadline. Also bind the result of
// asynchronous checks to the credential that actually performed them.
export function assertSameCreatorCredential(original: PilotSession, current: PilotSession) {
  if (original.id !== current.id || original.creatorKey !== current.creatorKey ||
      original.creatorBinding?.keyId !== current.creatorBinding?.keyId ||
      original.creatorBinding?.id !== current.creatorBinding?.id ||
      original.creatorBinding?.teamId !== current.creatorBinding?.teamId) {
    throw new PilotError(409, "workspace_changed", "Workspace access changed. Refresh the workspace to check the current status.");
  }
}

export function workspaceSummary(user: CustomerRecord, req?:Request) {
  const db = getCustomerStore();
  const creator = db.getCreator(user.id);
  return { ...(privateDrafts() ? {privatePreview:true} : {}), user: publicCustomer(user), operator: isOperator(user), mode: user.mode, provisioned: creator.state === "ready",
    setupStatus: ({unprovisioned:"new", provisioning:"pending", recovery_required:"review", failed:"failed", ready:"ready"} as const)[creator.state],
    ...(process.env.OPEN_OVERSKILL_HOSTED === "1" && isOperator(user) ? { administratorOnly: true } : {}),
    ...(user.mode === "live" && db.pilotGuidance(user.subject).pilotRole === "quiz_only" && {quizOnly:true as const}),
    credential: user.mode === "live" && creator.provisioned ? { ...creatorCredentialExpiry(creator.provisioned),
      verifiedForRenewal: !!(req && creator.binding && hasRenewalGrant(req,user,creator.binding.keyId)) } : undefined,
    limits: db.workspaceLimits(user.id) };
}

export function workspaceHome(user: CustomerRecord, req?:Request) {
  return { ...workspaceSummary(user, req), apps: getCustomerStore().listApps(user.id).map(publicWorkspaceApp) };
}

// A paused creator can still read their saved work. New templates require
// current access and never include another creator's identity or destination.
export async function workspaceLibrary(req: Request, user: CustomerRecord, builderAccess?: BuilderAccess): Promise<CampaignTemplate[]> {
  const db = getCustomerStore();
  if (db.getCreator(user.id).state !== "ready" || !db.templates().length) return [];
  if ((builderAccess ?? await creatorBuilderAccess(user)) !== "active") return [];
  if (requireCustomer(req).id !== user.id) throw new PilotError(401,"session_ended","Sign in again to continue.");
  try {
    workspaceSession(user);
    db.assertActiveCreator(user.id);
  } catch (error) {
    if (error instanceof PilotError && [403, 409, 503].includes(error.status)) return [];
    throw error;
  }
  return db.templates().flatMap(item => visibleTemplate(item, user.id) ?? []);
}

/** Explicit consent after a fresh login. Neither setup nor lost-key recovery can renew access. */
export async function renewWorkspace(req:Request, user:CustomerRecord, body:Record<string,unknown>) {
  const db = getCustomerStore();
  const prior = db.getCreator(user.id);
  const old = prior.binding;
  if (body.confirm !== true || Object.keys(body).length !== 1 || user.mode !== "live" || !user.emailVerified || !user.email ||
      !process.env.OPEN_OVERSKILL_PARENT_TEAM_ID || prior.state !== "ready" || !prior.key || !old ||
      old.externalId !== user.externalCreatorId || !old.expiresAt || !creatorCredentialExpiry(prior.provisioned).expired ||
      creatorCredentialExpiry(prior.provisioned).expiresAt !== old.expiresAt || !hasRenewalGrant(req,user,old.keyId)) {
    throw new PilotError(403,"renewal_unavailable","Verify the original account again before renewing expired access.");
  }
  if (!await renewalSupported()) throw new PilotError(503,"renewal_not_enabled","Renewal is unavailable here. Contact support for access to this workspace.");
  await checkCreatorWrite(req,user);
  const lock = db.claimOperation(user.id,"credential-recovery");
  if (!lock) throw new PilotError(409,"renewal_pending","A credential change is already in progress. Check with support.");
  try {
    if (db.getCreator(user.id).binding?.keyId !== old.keyId || !hasRenewalGrant(req,user,old.keyId,true)) {
      throw new PilotError(409,"renewal_changed","Workspace access changed. Refresh before continuing.");
    }
    db.logRecovery(user.id,user.id,"Requested access renewal");
    // Preserve proof of the creator's explicit request before network I/O. If
    // the response is lost, only a verified successor may enter key recovery.
    db.saveCreator(user.id,{key:prior.key,binding:old,provisioned:prior.provisioned!,renewalStarted:Date.now()});
    const result = await renewExpiredKey(old,user.email);
    if (!result.ok && result.status>=400 && result.status<500 && ![408,409].includes(result.status)) {
      db.saveCreator(user.id,{key:prior.key,binding:old,provisioned:prior.provisioned!,renewalStarted:prior.renewalStarted});
    }
    const invalid = new PilotError(409,"renewal_unconfirmed","Access renewal was not confirmed. Ask support to check this workspace before trying again.");
    if (!result.ok || result.json.replayed !== false || result.json.api_key?.recovery_required !== false) throw invalid;
    // Only the expired-only API can replace the deadline. Keep every identity and scope check.
    const session:PilotSession = {id:user.id,expiresAt:0,mode:"live",tokenHash:"",apps:new Set(),jobs:new Set(),
      creatorBinding:{...old,expiresAt:undefined}};
    acceptCreatorProvision(session,result.json,false,true,user.externalCreatorId);
    const expiry=session.creatorBinding?.expiresAt;
    if (!expiry || Date.parse(expiry)>Date.now()+30*86400000+30000 || !session.creatorKey || session.creatorKey===prior.key ||
        db.getCreator(user.id).binding?.keyId !== old.keyId) throw invalid;
    db.saveCreator(user.id,{key:session.creatorKey,binding:session.creatorBinding,provisioned:session.provisioned!});
    db.logRecovery(user.id,user.id,"Renewed expired workspace access");
    return {renewed:true,expiresAt:expiry};
  } finally { db.releaseOperation(user.id,"credential-recovery",lock); }
}

// Disregard the upstream message. Extra fields could describe an existing
// binding or a write, so keep ambiguous conflicts on the lookup path.
function setupErrorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(key => key !== "error" && key !== "message") ||
      ("message" in body && typeof body.message !== "string") || !("error" in body) ||
      !Object.hasOwn(body, "error") || typeof body.error !== "string") return;
  return body.error;
}

// Only these two capacity refusals permit a new attempt.
function retryableSetupRefusal(status: number, code?: string): PilotError | undefined {
  if (status === 403 && code === "creator_limit_reached") {
    return new PilotError(status, code, "This agency has reached its workspace limit. Ask your administrator to confirm space is available, then choose Create workspace again.");
  }
  if (status === 429 && code === "creator_rate_limited") {
    return new PilotError(status, code, "Too many workspaces were requested at once. Wait one minute, then choose Create workspace again.");
  }
}

/** User IDs and email come only from the authenticated server identity. */
export async function provisionWorkspace(req: Request, user: CustomerRecord) {
  const db = getCustomerStore();
  const previous = db.getCreator(user.id);
  if (previous.state === "ready") return { provisioned: true, simulated: user.mode === "demo" };
  // A backup may predate a successful workspace creation in Core.
  // Check the installation-wide restore marker before any remote check or claim.
  if (db.restoredPilot) throw new PilotError(403, "pilot_restored", restoredSetupMessage);
  if (user.mode === "live" && (!user.emailVerified || !user.email)) throw new PilotError(403, "verified_identity_required", "Verify your email with the sign-in provider before setting up a workspace.");
  await checkCreatorWrite(req, user);
  if (!db.claimProvisioning(user.id)) throw new PilotError(409, "provisioning_pending", "Workspace setup is pending reconciliation. No duplicate workspace was requested.");
  let phase: "preflight" | "creating" = user.mode === "live" ? "preflight" : "creating";
  try {
    if (user.mode === "demo") {
      const teamId = Number.parseInt(user.id.replaceAll("-", "").slice(0, 10), 16) || 1;
      db.saveCreator(user.id, { key: `demo-only-${user.id}`, provisioned: { team: { id: teamId, name: `${user.name}'s workspace` }, mocked: true } });
    } else {
      const result = await provisionCreator({
        name: `${user.name}'s workspace`.slice(0, 92), userEmail: user.email, externalCreatorId: user.externalCreatorId,
        beforeCreate: () => {
          // The operator can remove or pause this client during the capability
          // read. Check the original session immediately before dispatch.
          if (db !== getCustomerStore()) accessChanged();
          const current = requireCustomer(req);
          if (current.id !== user.id || current.externalCreatorId !== user.externalCreatorId ||
              !current.emailVerified || current.email !== user.email) {
            throw new PilotError(401, "session_ended", "Sign in again to continue.");
          }
          db.assertActiveCreator(user.id);
          phase = "creating";
          return true;
        },
      });
      // A response is persisted for this immutable identity even if the browser logs out while waiting.
      if (!result.ok) {
        const code = setupErrorCode(result.json);
        const refusal = retryableSetupRefusal(result.status, code);
        if (refusal) {
          db.releaseProvisioning(user.id);
          throw refusal;
        }
        // Core declined to create a binding. Keep a non-retryable support
        // hold without recording or exposing anyone's account history.
        const uncertain = result.status >= 500 || result.status === 408 ||
          (result.status === 409 && code !== "creator_account_link_required");
        db.markCreatorState(user.id, uncertain ? "recovery_required" : "failed");
        throw new PilotError(result.status >= 500 ? 502 : result.status, "workspace_setup_failed", "Workspace setup was not confirmed. No automatic retry was made.");
      }
      const session: PilotSession = { id: user.id, expiresAt: 0, mode: "live", tokenHash: "", apps: new Set(), jobs: new Set() };
      acceptCreatorProvision(session, result.json, false, false, user.externalCreatorId);
      if (session.creatorKey) db.saveCreator(user.id, { key: session.creatorKey, binding: session.creatorBinding, provisioned: session.provisioned! });
      else {
        if (session.creatorBinding && session.provisioned) db.recordMissingKey(user.id,session.creatorBinding,session.provisioned);
        else db.markCreatorState(user.id,"recovery_required");
        throw new PilotError(409, "workspace_key_recovery_required", "Your workspace exists, but its access key needs secure recovery.");
      }
    }
  } catch (error) {
    // Never decide whether a write was issued from an error code alone. A
    // dropped response after dispatch must keep the original setup on hold.
    if (phase === "preflight") {
      db.releaseProvisioning(user.id);
    } else if (db.getCreator(user.id).state === "provisioning") db.markCreatorState(user.id, "recovery_required");
    throw error;
  }
  if (requireCustomer(req).id !== user.id) throw new PilotError(401, "session_ended", "Sign in again to continue.");
  return { provisioned: true, simulated: user.mode === "demo" };
}

async function readWorkspaceCredits(session: PilotSession) {
  const teamId = creatorCreditTeamId(session.provisioned);
  if (session.mode === "demo") return normalizeCreditAccountUsage({ team_id: teamId, credits: { balance: 1000 } }, teamId, { simulated: true });
  return readCreditAccountSnapshot(teamId, () => getCreatorUsage(session), () => getUsage(session));
}

export async function workspaceCredits(user: CustomerRecord) {
  return readWorkspaceCredits(workspaceSession(user));
}

// Only the bounded agency requires the first-build contract. An older Core
// can return a perfectly valid catalog while ignoring a new query parameter.
async function currentPackCatalog(session: PilotSession) {
  const db = getCustomerStore();
  const response = await getCreatorPackCapability(session, db.boundedAgency ? "agency_build_v1" : undefined);
  if (!response.ok || response.json?.version !== "creator-credit-packs-v1" || response.json.available !== true || !Array.isArray(response.json.packs)) return null;
  const ambiguousIds = new Set<string>();
  if (db.boundedAgency) {
    const proof = response.json.readiness;
    const parent = Number(process.env.OPEN_OVERSKILL_PARENT_TEAM_ID);
    const origin = process.env.OPEN_OVERSKILL_ORIGIN;
    const team = creatorCreditTeamId(session.provisioned);
    if (proof?.version !== "agency_build_v1" || proof.ready !== true ||
        !Number.isSafeInteger(parent) || parent <= 0 || proof.partner_team_id !== parent ||
        proof.team_id !== team || team === parent || session.creatorBinding?.teamId !== team ||
        !origin || proof.return_origin !== origin) return null;
    // Count IDs before dropping malformed or non-USD quotes. A duplicate
    // makes that pack ambiguous both before the one order and on resume.
    const seen = new Set<string>();
    for (const pack of response.json.packs) {
      if (typeof pack?.id !== "string") continue;
      if (seen.has(pack.id)) ambiguousIds.add(pack.id);
      seen.add(pack.id);
    }
  }
  const packs = response.json.packs.flatMap(p => {
    if (!p || typeof p !== "object" || Array.isArray(p)) return [];
    if (typeof p.id !== "string" || ambiguousIds.has(p.id)) return [];
    if (db.supervised && "currency" in p && p.currency !== "usd" && p.currency !== "USD") return [];
    const credits = p.total_credits ?? p.credits;
    const priceCents = p.discounted_price_cents ?? p.price_cents;
    if (typeof credits !== "number" || !Number.isFinite(credits) || credits < 0 || !Number.isSafeInteger(priceCents) || Number(priceCents) < 0) return [];
    return [{ id: p.id, name: text(p.display_name || p.name, 120) || p.id, credits, priceCents: Number(priceCents), currency: "USD", description: text(p.tagline, 500) || "" }];
  });
  return redactSecrets(packs, [session.creatorKey || "", process.env.OVERSKILL_PARTNER_API_KEY || ""]) as typeof packs;
}

// A pending order has already spent its one local permission. Check the
// original quote, without granting permission to start a second order.
export async function canResumeAgencyPack(session: PilotSession, order: Pick<CustomerPurchase, "packId" | "priceCents" | "credits">) {
  try {
    const packs = await currentPackCatalog(session);
    const matches = packs?.filter(pack => pack.id === order.packId);
    return matches?.length === 1 && matches[0].priceCents === order.priceCents && matches[0].credits === order.credits;
  } catch {
    // Losing catalog access must not hide an otherwise readable receipt.
    return false;
  }
}

export async function workspacePacks(user: CustomerRecord) {
  const session = workspaceSession(user);
  if (user.mode === "demo") return { packs: [], checkoutAvailable: false, simulated: true,
    message: "This local demo makes no purchases. Live mode reads the existing Overskill catalog; checkout will open after the creator-bound purchase contract is connected." };
  const db = getCustomerStore();
  if (!db.canReviewCatalog(user.id)) return {packs:[], checkoutAvailable:false, simulated:false,
    message:"Checkout is closed for this workspace during the supervised pilot."};
  const safePacks = await currentPackCatalog(session);
  if (!safePacks) {
    return { packs: [], checkoutAvailable: false, simulated: false, message: db.boundedAgency
      ? "We couldn’t confirm the first build for this workspace. Ask your agency to check setup before paying. You can still review earlier receipts."
      : "Purchasing is not enabled for this workspace yet. Your existing credits remain available for building." };
  }
  if (db.supervised) {
    const matched = safePacks.filter(p => db.approvedPack(user.id,p));
    const available = matched.length === 1;
    return { packs:available ? matched : safePacks, checkoutAvailable:available, simulated:false,
      message:available ? "One pack is approved. Check the final total on Whop before paying." :
        "These prices are for review. New purchases are closed for this pilot." };
  }
  return { packs: safePacks, checkoutAvailable: safePacks.length > 0, simulated: false, message: "Existing Overskill packs fund this creator workspace. Payment and credit confirmation come from Overskill." };
}

export function ownedApp(user: CustomerRecord, id: string): CustomerApp {
  const app = getCustomerStore().getApp(user.id, id);
  if (!app) throw new PilotError(404, "app_not_found", "App not found in your workspace.");
  return app;
}

// A page left open can outlive its publication. Verify just the tracked
// release, without reading conversations or rewriting the saved app.
export async function readCurrentPublication(user: CustomerRecord, id: string, expectedRelease?: string) {
  const app = ownedApp(user, id);
  const unavailable = () => new PilotError(409, "publication_unconfirmed",
    "We couldn’t confirm this public link. Refresh the app before sharing it.");
  const current = (record: CustomerApp) => user.mode === "live" && record.simulated === false &&
    (expectedRelease === undefined || publicationRef(record) === expectedRelease) &&
    record.deployState === "published" && !record.deployIssue && !record.operationToken &&
    (!record.submissionState || record.submissionState === "confirmed") &&
    record.status?.status === "completed" && record.status.job_id === record.jobId &&
    record.status.app_id === record.appId && record.appId === app.appId && record.jobId === app.jobId &&
    record.deploymentId === app.deploymentId && record.previousDeploymentId === app.previousDeploymentId &&
    record.publishedUrl === app.publishedUrl;
  if (!app.appId || !app.jobId || !app.publishedUrl || !app.deploymentId ||
      !Number.isSafeInteger(app.deploymentId) || app.deploymentId < 1 || !current(app)) throw unavailable();
  const session = workspaceSession(user);
  const status = await getDeploymentStatus(session, app.appId, app.deploymentId).catch(() => null);
  const url = status?.ok && status.json?.capabilities?.deployment_tracking === "request-v1"
    ? verifiedPublication(app, status.json) : null;
  if (!url || url !== app.publishedUrl || !current(ownedApp(user, id))) throw unavailable();
  assertSameCreatorCredential(session, workspaceSession(user));
  if (publicWorkspaceApp(app).publishedUrl !== url) throw unavailable();
  return { id, jobId: app.jobId, url };
}

function demoStatus(app: CustomerApp): StatusResponse {
  const elapsed = Date.now() - Date.parse(app.status?.started_at || app.createdAt);
  const done = elapsed >= 6500;
  return { app_id: app.appId, job_id: app.jobId, status: done ? "completed" : "processing",
    progress: done ? 100 : Math.min(95, Math.max(8, elapsed / 65)), message: done ? "Demo preview ready" : "Preparing your sample preview",
    app: { id: app.appId, name: app.name, status: done ? "generated" : "generating", preview_url: done ? `/api/workspace/apps/${app.id}/preview` : null },
    started_at: app.status?.started_at || app.createdAt, completed_at: done ? new Date(Date.parse(app.status?.started_at || app.createdAt) + 6500).toISOString() : null };
}

export async function readWorkspaceApp(user: CustomerRecord, id: string) {
  const db = getCustomerStore();
  let app = ownedApp(user, id);
  // An unacknowledged request has no new job or deployment to poll. In
  // particular an older job read must not rewrite the pending publication.
  if (app.operationToken) return publicWorkspaceApp(app);
  const original = app;
  if (user.mode === "demo") {
    const status = demoStatus(app);
    app = { ...app, status, messages: [
      { id: 1, role: "user", content: app.prompt, status: "completed", thinking_status: null, flow: [], created_at: app.updatedAt, updated_at: app.updatedAt },
      { id: 2, role: "assistant", content: status.status !== "completed" ? "Preparing a sample preview to demonstrate the build experience."
        : app.campaign ? "Try an answer in the quiz, then check the booking or funnel link. Use Edit campaign to change this demo. Chat requests are saved without generating changes."
        : app.demoExample?.id === "tracker" ? "Try the checkboxes in the preview. Edit tracker changes your copy. Reuse tracker prepares the steps for another client. This demo uses no AI or credits."
        : demoResponse(app), status: status.status, thinking_status: null, flow: [], created_at: app.updatedAt, updated_at: app.updatedAt },
    ] };
    if (!db.compareAndSwapApp(user.id, original, app)) app = ownedApp(user, id);
  } else if (app.jobId && app.appId) {
    const session = workspaceSession(user);
    const [progress, transcript] = await Promise.all([getStatus(session, app.jobId), getMessages(session, app.jobId)]);
    if (!progress.ok) throw new PilotError(502, "progress_unavailable", "Build progress is unavailable. The build may still be running; refresh to check it.");
    // Core echoes the requested identifier, including a numeric message-ID
    // fallback encoded as a string. Another job for this app is not our build.
    const status = checkedStatus(progress.json, app.appId, app.jobId);
    if (transcript.ok && (transcript.json.app_id !== app.appId || transcript.json.job_id !== app.jobId)) throw new PilotError(502, "workspace_response_mismatch", "The service returned a different conversation.");
    const messages = transcript.ok ? checkedMessages(transcript.json.messages, [session.creatorKey || "", process.env.OVERSKILL_PARTNER_API_KEY || ""]) : app.messages;
    app = { ...app, status:hideDraftOrigins(status), messages:hideDraftOrigins(messages), updatedAt: now() };
    if ((app.deployState === "queued" || app.deployState === "published") && app.deploymentId) {
      const latest = await getDeploymentStatus(session, app.appId, app.deploymentId);
      const receipt = latest.json?.deployment;
      // A previous production URL may have been withdrawn or superseded.
      // Use only the saved request reference, even if the host stops replying
      // or returns a different publication. Neither proves this one is offline.
      const reference = Number.isSafeInteger(app.deploymentId) && app.deploymentId > 0 &&
        app.deploymentId > (app.previousDeploymentId ?? 0) ? app.deploymentId : null;
      app = { ...app, publishedUrl: null, deployState: "queued", publicationFailed: undefined,
        deployIssue: reference
          ? `Publication unconfirmed. This version may already be live. Don’t publish again or share a link. Send ${db.boundedAgency ? "your agency" : "support"} publication reference ${reference} and the time privately.`
          : "We couldn’t verify this publication. Wait before sharing any links." };
      if (latest.ok && latest.json?.app_id === app.appId && receipt?.id === app.deploymentId && receipt?.environment === "production") {
        const url = verifiedPublication(app, latest.json);
        if (url) {
          app = { ...app, deployState: "published", publishedUrl: url, deployIssue: undefined };
        } else if (receipt.status === "failed" && latest.json.capabilities?.deployment_tracking === "request-v1" &&
            Number.isSafeInteger(receipt.id) && receipt.id > (app.previousDeploymentId ?? 0)) {
          // Keep the original request in place. A failure can precede the
          // worker attempt and says nothing about any earlier live version.
          app = { ...app, publicationFailed: true,
            deployIssue: `Publication failed. Keep this app and send ${db.boundedAgency ? "your agency" : "support"} reference ${receipt.id}. Don’t publish again.` };
        } else if (["failed", "superseded", "stalled"].includes(receipt.status)) {
          app = { ...app, publishedUrl: null, deployIssue: `Hold off on sharing this link. If the problem continues, contact support with reference ${app.deploymentId} (${receipt.status}).` };
        } else if (["pending","deploying","verifying"].includes(receipt.status)) {
          app = { ...app, deployIssue: undefined };
        }
      }
    }
    if (!db.compareAndSwapApp(user.id, original, app)) app = ownedApp(user, id);
  }
  return publicWorkspaceApp(app);
}

export function validBuildRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

// A pre-build draft confers no right to a withdrawn template. Only an existing
// app can continue editing the creator's own saved copy.
function campaignSource(user: CustomerRecord, custom: Pick<Personalization, "id" | "version" | "routes">, existing?: CustomerApp) {
  const template = !existing && getCustomerStore().templates().find(t => t.id === custom.id);
  const source = template ? visibleTemplate(template, user.id) : existing?.campaign;
  if (!source || source.id !== custom.id || source.version !== custom.version) {
    throw new PilotError(409, "stale_template", "That template is no longer available in this version. Refresh your workspace.");
  }
  if (custom.routes && custom.routes.length !== source.choices.length) {
    throw new PilotError(400, "invalid_campaign", "Choose a custom or default link for each answer.");
  }
  return source;
}

export async function workspaceQuizDraft(req: Request, user: CustomerRecord, input: Record<string, unknown>) {
  const { action, revision, version } = input;
  const review = action === "review_update";
  const replace = action === "replace";
  const fields = action === "save" || replace ? ["action", "revision", "campaign"] :
    review ? ["action", "revision", "version"] : ["action", "revision"];
  if ((action !== "save" && action !== "resume" && action !== "discard" && !review && !replace) ||
      (!validBuildRequestId(revision) && !(action === "save" && revision === null)) ||
      (replace && !Object.hasOwn(input, "campaign")) ||
      Object.keys(input).some(key => !fields.includes(key))) {
    throw new PilotError(400, "invalid_input", "Choose a quiz draft action and its current revision.");
  }
  // Check the original session and current access before opening any private
  // copy. Saving does not require a balance, reserve an app or start a build.
  await checkCreatorWrite(req, user);
  const session = workspaceSession(user);
  const db = getCustomerStore();
  if (action === "discard") {
    db.changeQuizDraft(user.id, revision, null);
    return { draft: null };
  }
  if (review || replace) db.assertQuizUpdateAllowed();
  const saved = action === "save" ? null : db.quizDraft(user.id);
  if (action !== "save" && (!saved || saved.revision !== revision)) {
    throw new PilotError(409, "draft_changed", "Your quiz draft changed. Refresh your workspace before continuing.");
  }
  let proposal = action === "resume" ? saved?.campaign : input.campaign;
  let updatedTemplate: CampaignTemplate | undefined;
  let previousQuestion: string | undefined;
  let previousButton: string | undefined;
  let previousLinks: { cta: string; destination: string }[] | undefined;
  if (review && saved) {
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      throw new PilotError(400, "invalid_input", "Choose the new template version.");
    }
    const { id, business, color, destination, question, routes, cta } = quizDraftPersonalization(saved.campaign);
    updatedTemplate = campaignSource(user, { id, version });
    proposal = { id, version, business, color, destination, question: updatedTemplate.question };
    // Only the current creator's saved copy can supply the earlier wording.
    if (question !== updatedTemplate.question) previousQuestion = question;
    if (cta && cta !== updatedTemplate.cta) previousButton = cta;
    // The agency may have reordered or replaced the answers. Show the client's
    // custom links for reference only, with no assignment to the new choices.
    previousLinks = routes?.flatMap(route => route ? [route] : []);
  }
  const campaign = quizDraftPersonalization(proposal);
  if ((review || replace) && saved) {
    if (campaign.id !== saved.campaign.id) {
      throw new PilotError(409, "draft_changed", "Your quiz draft changed. Refresh your workspace before continuing.");
    }
    if (campaign.version <= saved.campaign.version) {
      throw new PilotError(409, "stale_template", "Choose a newer version of your saved quiz.");
    }
  }
  const template = updatedTemplate ?? campaignSource(user, campaign);
  const secrets = [session.creatorKey || "", process.env.OVERSKILL_PARTNER_API_KEY || "", process.env.OPEN_OVERSKILL_OPERATOR_TOKEN || ""];
  const content = { template, campaign, ...(review && { update: true }),
    ...(previousQuestion && { previousQuestion }), ...(previousButton && { previousButton }),
    ...(previousLinks?.length && { previousLinks }) };
  if (JSON.stringify(redactSecrets(content, secrets)) !== JSON.stringify(content)) {
    throw new PilotError(400, "invalid_campaign", "Use public quiz text and links without credentials.");
  }
  const draft = saved && !replace ? saved : db.changeQuizDraft(user.id, revision, campaign, replace);
  if (!draft) throw new PilotError(409, "draft_changed", "Your quiz draft changed. Refresh your workspace before continuing.");
  return { draft: { revision: draft.revision, ...content } };
}

async function verifyLite(session: PilotSession, appId:string, unpublished:boolean) {
  const saved = await getApp(session,appId).catch(() => null);
  if (!saved?.ok || saved.json?.id !== appId || saved.json.ai_model !== "overskill-lite") {
    throw new PilotError(503, "model_unverified", "We couldn’t confirm this app uses Lite. No change was requested. Contact support before trying again.");
  }
  if (unpublished && (saved.json.published_at || saved.json.production_url ||
      saved.json.status === "published" || saved.json.status === "generating")) {
    throw new PilotError(409,"workspace_changed","This approval requires a finished, unpublished draft. Refresh the app before continuing.");
  }
}

// The status of an old job can still be completed after a newer turn
// started. A fresh private grant also verifies the latest accepted job,
// its worker and this creator's right to read that specific revision.
async function verifyAgencyDraft(req: Request, user: CustomerRecord, session: PilotSession, app: CustomerApp, expected?:DraftRevision): Promise<PublicationWindow|null> {
  const jobId = app.jobId;
  const unavailable = () => new PilotError(503,"draft_verification_failed","We couldn’t verify this private preview. No change was requested.");
  if (!jobId || !session.creatorKey || !privateDrafts() || !receiptsEnabled()) throw unavailable();
  const progress = await getStatus(session,jobId).catch(() => null);
  if (!progress?.ok || !progress.json) throw unavailable();
  if (progress.json.status !== "completed" || progress.json.app_id !== app.appId ||
      progress.json.job_id !== jobId || (progress.json.app && progress.json.app.id !== app.appId)) {
    throw new PilotError(409,"workspace_changed","Refresh the latest completed draft before requesting this change.");
  }
  const current = () => {
    if (requireCustomer(req).id !== user.id) throw new PilotError(401,"session_ended","Sign in again to continue.");
    assertSameCreatorCredential(session,workspaceSession(user));
    const db = getCustomerStore();
    return db.boundedAgency && db.getApp(user.id,app.id)?.jobId === jobId;
  };
  if (!current()) throw unavailable();
  try {
    let window:PublicationWindow|null = null;
    const draft = await draftFile({appId:app.appId,jobId,key:session.creatorKey,builder:process.env.OPEN_OVERSKILL_ORIGIN!},
      "/","HEAD",current,expected,value=>{ window=value; });
    if (draft.status !== 200) throw unavailable();
    return window;
  } catch (error) {
    if (error instanceof PilotError && (error.status === 401 || error.code === "workspace_changed" || error.code === "stale_publication")) throw error;
    throw unavailable();
  }
}

// Recheck resolved buttons on demo builds and publications, including
// older saved copies. Editing stays available without rewriting a save.
function checkDemoButtons(user: CustomerRecord, campaign?: CustomerApp["campaign"]) {
  if (user.mode !== "demo" || !campaign) return;
  if (campaign.choices.some((_, i) => {
    const button = campaign.routes?.[i] ?? campaign;
    return sampleButtonConflict(button.cta, button.destination);
  })) {
    throw new PilotError(400, "invalid_destination", "Edit the campaign and match each button to its sample destination before trying again.");
  }
}

// Keep free drafts editable. Reject a demo destination before any live
// payment check, reservation, generation or publication. Check every route.
function checkPracticeLinks(user: CustomerRecord, campaign?: Pick<Personalization,"destination"|"routes">) {
  if (user.mode !== "live" || !campaign) return;
  if (isPracticeAddress(campaign.destination) || campaign.routes?.some(route => route && isPracticeAddress(route.destination))) {
    throw new PilotError(400, "invalid_destination", "Replace the demo links in the campaign with your own public links first.");
  }
}

export async function generateWorkspaceApp(req: Request, user: CustomerRecord, input: Record<string, unknown>) {
  const custom = "campaign" in input ? personalization(input.campaign) : undefined;
  const allowed = custom ? ["appId","campaign","expectedJobId","requestId","draftRevision","adoptTemplate"] : ["appId","prompt","expectedJobId","requestId"];
  const db = getCustomerStore();
  let share: TrackerReference | undefined;
  if ("tracker" in input) {
    if (user.mode !== "demo" || db.mode !== "demo" || custom || "appId" in input || "expectedJobId" in input) {
      throw new PilotError(400, "invalid_tracker", "Use a shared tracker only for a new local demo app.");
    }
    share = trackerReference(input.tracker);
    allowed.push("tracker");
  }
  let setAsideDraftRevision: string | undefined;
  if ("setAsideDraftRevision" in input) {
    if (!db.supervised || "appId" in input || "expectedJobId" in input || "draftRevision" in input ||
        !validBuildRequestId(input.setAsideDraftRevision)) {
      throw new PilotError(400, "invalid_input", "Only a separate first build in a supervised pilot can leave a saved quiz aside.");
    }
    setAsideDraftRevision = input.setAsideDraftRevision;
    allowed.push("setAsideDraftRevision");
  }
  if (Object.keys(input).some(k => !allowed.includes(k))) {
    throw new PilotError(400, "invalid_input", "Choose one template or send one prompt with an optional workspace app ID.");
  }
  let draftRevision: string | undefined;
  if ("draftRevision" in input) {
    if ("appId" in input || "expectedJobId" in input || !validBuildRequestId(input.draftRevision)) {
      throw new PilotError(400, "invalid_input", "Use a saved quiz draft only when creating a new app from a template.");
    }
    draftRevision = input.draftRevision;
  }
  const requestText = custom ? undefined : inputString(input.prompt, "prompt", 10_000)!;
  const id = inputString(input.appId, "appId", 80, false);
  let requestId: string | undefined;
  if ("requestId" in input) {
    if (!validBuildRequestId(input.requestId)) throw new PilotError(400, "invalid_input", "Invalid build request reference.");
    requestId = input.requestId;
    // Fast refusal even if the app is still building or has since changed.
    // reserveBuild checks again inside its transaction after remote reads.
    db.assertNewBuildRequest(user.id, requestId);
  }
  const existing = id ? ownedApp(user, id) : undefined;
  if (db.supervised) {
    db.assertBuildOpen(user.id, "appId" in input, existing);
    if (!existing && !draftRevision) db.assertSetAsideDraft(user.id, setAsideDraftRevision);
  }
  if (!existing && "expectedJobId" in input) {
    throw new PilotError(400, "invalid_input", "Include the reviewed version only when editing an app.");
  }
  // Two tabs can both show completed previews. Bind the edit to the one the
  // creator reviewed before reading credits. reserveBuild checks the full
  // snapshot again under its write lock after the remote checks.
  if (existing && (!existing.jobId || input.expectedJobId !== existing.jobId ||
      existing.status?.job_id !== existing.jobId || existing.status.app_id !== existing.appId)) {
    if (custom) throw new PilotError(409, "stale_campaign", "Your saved campaign changed. Refresh the app and check the current booking link before editing.");
    throw new PilotError(409, "workspace_changed", "This app changed. Choose Refresh state and review the latest preview before sending your changes. No edit was submitted.");
  }
  if (existing && (existing.submissionState !== "confirmed" || ["queued", "processing"].includes(existing.status?.status || "queued"))) {
    throw new PilotError(409, "build_in_progress", "Wait for this build to finish, or refresh its current state before editing.");
  }
  const adopt = "adoptTemplate" in input;
  if (adopt) {
    db.assertQuizUpdateAllowed();
    if (input.adoptTemplate !== true || !custom?.routes || !existing?.campaign || existing.status?.status !== "completed") {
      throw new PilotError(400, "invalid_campaign", "Review each answer and link before updating this completed quiz.");
    }
    if (existing.campaign.id !== custom.id || custom.version <= existing.campaign.version) {
      throw new PilotError(409, "stale_template", "Choose a newer version of this quiz.");
    }
  }
  const editingTracker = existing?.demoExample?.id === "tracker";
  const wantsTracker = user.mode === "demo" && (share || editingTracker || requestText?.startsWith(trackerStart));
  const tracker = wantsTracker ? parseTracker(requestText ?? "") : null;
  if (wantsTracker && (!tracker || (existing && !editingTracker))) {
    throw new PilotError(400, "invalid_tracker", "Start a new tracker or edit an existing tracker. Keep the first line, Client and Title (60 characters combined), then add 2 to 6 different steps starting with a dash and a space. Use plain text up to 90 characters per step.");
  }
  if (share && tracker && /^sample\s+client$/iu.test(tracker.client)) {
    throw new PilotError(400, "invalid_tracker", "Replace Sample Client with a fictional client name before building.");
  }
  checkPracticeLinks(user, custom ?? existing?.campaign);
  const session = workspaceSession(user);
  if (db.supervised) {
    // An earlier confirmation may have been refunded. Refresh that exact
    // receipt before admission, then recheck it inside the write transaction.
    const {confirmSupervisedPayment} = await import("./customer-purchases");
    if (!await confirmSupervisedPayment(user)) {
      throw new PilotError(403, "supervised_build_closed", "Refresh the original payment with support. No new build was requested.");
    }
    assertSameCreatorCredential(session, workspaceSession(user));
    db.assertBuildOpen(user.id, !!existing, existing);
  }
  // A failed or malformed read here is a definite refusal. No request or
  // reservation exists yet. Never apply this handling to a generation write.
  const credits = await readWorkspaceCredits(session).catch((error: unknown) => {
    if (error instanceof PilotError) throw error;
    return null;
  });
  if (requireCustomer(req).id !== user.id) throw new PilotError(401, "session_ended", "Sign in again to build.");
  const funding = workspaceFundingState(credits);
  if (funding === "unknown") throw new PilotError(503, "credits_unavailable", "Credit information is unavailable. No build was requested.");
  if (funding === "negative") throw new PilotError(402, "credits_required", "Your workspace balance is below zero. Review Credits & account and check any unexpected charges with support. No build was requested.");
  if (funding === "empty") throw new PilotError(402, "credits_required", "Add credits to your workspace before starting a build. No build was requested.");
  if (funding === "reserved") throw new PilotError(409, "credits_reserved", "Your available credits are reserved for other work. Refresh after that work finishes. No build was requested.");
  // Lite mode requests a model. Core selects the actual model
  // on creation and reuses the stored choice on edits. This is no cost cap.
  const pilot = session.mode === "live" ? process.env.OPEN_OVERSKILL_LITE_PILOT ?? "0" : "0";
  if (pilot !== "0" && pilot !== "1") {
    throw new PilotError(503, "model_unverified", "The builder needs a configuration check. No build was requested.");
  }
  if (pilot === "1" && existing) {
    await verifyLite(session, existing.appId, db.boundedAgency);
    if (requireCustomer(req).id !== user.id) throw new PilotError(401, "session_ended", "Sign in again to build.");
    if (db.boundedAgency) await verifyAgencyDraft(req,user,session,existing);
  }
  await checkCreatorWrite(req, user);
  if (user.mode === "live") assertSameCreatorCredential(session, workspaceSession(user));
  if (db !== getCustomerStore()) accessChanged();
  // Resolve the version after the last remote check and before reserving a
  // build. The single-process store saves the new snapshot without yielding.
  // Only an explicit update can read new wording from the shared library.
  let campaign = existing?.campaign;
  if (custom) {
    const source = campaignSource(user, custom, adopt ? undefined : existing);
    if (existing?.campaign?.routes && !custom.routes) {
      throw new PilotError(409, "stale_campaign", "Reload this page and review the links for each answer before editing.");
    }
    campaign = { ...source, ...custom };
    if (!campaign.routes?.some(Boolean)) delete campaign.routes;
    if (adopt && existing?.campaign && sameQuizOutput(existing.campaign, campaign)) {
      throw new PilotError(400, "invalid_campaign", "This quiz already matches your app. No edit was submitted.");
    }
  }
  checkDemoButtons(user, campaign);
  const prompt = requestText ?? `${existing ? "Update" : "Create"} ${campaign!.title} for ${campaign!.business}.`;
  const localId = existing?.id || randomUUID();
  const time = now();
  const name = tracker ? `${tracker.client} · ${tracker.title}` : campaign ? `${campaign.business} · ${campaign.title}`.slice(0, 64) : existing?.name || prompt.replace(/\s+/g, " ").slice(0, 64);
  // Capture the same operator for the reserved intent and the submitted turn.
  const partner = user.mode === "live" ? livePartnerSlug() :
    process.env.OVERSKILL_PARTNER_SLUG || "open-overskill";
  if (!partner) throw new PilotError(503, "operator_access_unknown", "Contact your agency. No build was requested.");
  // An explicit reset must remove earlier links in the generated app as well.
  const brief = custom && campaign ? buildBrief({ ...campaign, routes: custom.routes }, !!existing) : undefined;
  const quizBriefs = campaign && user.mode === "live"
    ? quizHistory(existing, brief ? quizBrief(brief, campaign.title) : undefined) : [];
  const generation = (settings: Settings | null) => ({
    ...(privateDrafts() ? { requiredPreview: "inline_v1" as const } : {}),
    ...(db.boundedAgency ? { requiredModelPolicy: "lite_low_v1" as const } : {}),
    ...(pilot === "1" ? { requestedModel: "overskill-lite" as const, thinkingEffort: "low" } : {}),
    prompt: brief ?? prompt, appId: existing?.appId, name,
    partnerContext: ["Build the app described by this customer. Customer data and app access are isolated to the authenticated creator workspace.", settings?.instructions].filter(Boolean).join("\n"),
    attribution: { partner, display_name: settings?.name || builderConfig.name, powered_by: "Overskill", show_attribution: true }
  });
  const reservation = db.reserveBuild(user.id, { id: localId, userId: user.id, requestId, appId: existing?.appId || "", jobId: null,
    name,
    ...(draftRevision ? { draftRevision } : {}),
    previousDeploymentId: existing?.deploymentId ?? existing?.previousDeploymentId,
    ...(existing?.demoDomains ? { demoDomains: existing.demoDomains } : {}),
    ...(existing && user.mode === "demo" ? { demoPublication: publishedDemo(user, existing) } : {}),
    ...(existing?.domainRequest ? { domainRequest: existing.domainRequest } : {}),
    ...(quizBriefs.length ? { quizBriefs } : {}),
    ...(campaign ? { campaign } : {}), prompt, status: null, messages: [], publishedUrl: null,
    deployState: "idle", createdAt: existing?.createdAt || time, updatedAt: time, simulated: user.mode === "demo", submissionState: "pending" }, existing,
    user.mode === "live" && receiptsEnabled() ? settings => operationIntent(user,session,existing ? "edit" : "build",
      existing?.appId,generationBody(generation(settings),config)) : undefined, setAsideDraftRevision, share);
  const {pending} = reservation;
  let app: CustomerApp = pending;
  if (user.mode === "demo") {
    // Use the settings captured with this build. Reading today's settings
    // when rendering would silently change a previously published preview.
    const {settings} = reservation;
    const example = tracker ? {demoExample:{id:"tracker", edited:!!existing}} : exampleBuild(existing, prompt);
    app = { ...app, ...example,
      ...(settings ? {demoBrand: {name:settings.name, mark:settings.mark}} : {}),
      appId: existing?.appId || `demo-${localId}`, jobId: `demo-${randomUUID()}`, submissionState: "confirmed", operationToken: undefined };
    app.status = { job_id: app.jobId, app_id: app.appId, status: "queued", progress: 0, message: "Starting sample preview", app: null, started_at: time, completed_at: null };
    return publicWorkspaceApp(db.finishAppWrite(user.id, pending, app));
  }
  try {
    const key = db.receiptKey(pending);
    const result = await generate(session, generation(reservation.settings), key);
    if (!result.ok && [400, 401, 402, 403, 404, 405, 422, 429].includes(result.status) &&
        consistentRefusal(pending, key, result.json)) {
      db.releaseBuild(user.id, reservation.day, pending);
      throw new PilotError(result.status, "build_rejected", db.supervised
        ? "This request was declined and used the approved attempt. Keep your receipt and contact your agency. Don’t pay or submit again."
        : "Overskill declined this build. Check your workspace access and available credits before submitting again.");
    }
    const jobId = typeof result.json.job_id === "string" && result.json.job_id.length > 0 && result.json.job_id.length <= 160
      ? result.json.job_id : Number.isSafeInteger(result.json.message_id) && Number(result.json.message_id) > 0 ? String(result.json.message_id) : null;
    if (!result.ok || typeof result.json.app_id !== "string" || !result.json.app_id || !jobId || session.jobs.has(jobId) ||
        (existing ? result.json.app_id !== existing.appId : session.apps.has(result.json.app_id))) {
      throw new PilotError(502, "submission_unconfirmed", "The build submission was not confirmed. It may have reached Overskill. No automatic retry was made.");
    }
    app = { ...app, appId: result.json.app_id, jobId, submissionState: "confirmed", operationToken: undefined,
      status: { job_id: jobId, app_id: result.json.app_id, status: "queued", progress: 0, message: "Build queued", app: null, started_at: time, completed_at: null } };
    return publicWorkspaceApp(db.finishAppWrite(user.id, pending, app));
  } catch (error) {
    if (error instanceof PilotError && error.code === "build_rejected") throw error;
    db.compareAndSwapApp(user.id, pending, { ...pending, submissionState: "unknown", updatedAt: now() });
    throw error;
  }
}

export async function deployWorkspaceApp(req: Request, user: CustomerRecord, id: string, expectedJobId: string, reviewRef?:string) {
  const db = getCustomerStore();
  if (reviewRef && !db.boundedAgency) throw new PilotError(400,"invalid_publication","Refresh this app before publishing.");
  if (db.supervised && !db.boundedAgency) db.assertPublishOpen();
  const app = ownedApp(user, id);
  db.assertPublishOpen(user.id,app);
  // Bind the user's click to the reviewed revision. The store compares the
  // complete row again under its write lock after the remote access checks.
  if (!app.jobId || app.jobId !== expectedJobId || app.status?.job_id !== expectedJobId || app.status.app_id !== app.appId) {
    throw new PilotError(409, "stale_publication", "This app changed in another tab. Refresh the app and review the latest preview before publishing. Nothing was sent.");
  }
  if (app.status?.status !== "completed") throw new PilotError(409, "build_not_complete", "Finish the build before publishing.");
  if (app.deployState !== "idle") return publicWorkspaceApp(app);
  checkPracticeLinks(user, app.campaign);
  checkDemoButtons(user, app.campaign);
  const session = workspaceSession(user);
  let body:DeploymentBody = trackedDeployBody;
  const preview = db.boundedAgency ? await import("./agency-preview") : undefined;
  let fresh:PublicationWindow|null = null;
  preview?.assertPreviewServed(req,id,expectedJobId,reviewRef);
  if (user.mode === "live") {
    requireLiveConfiguration();
    if (db.boundedAgency) {
      const {confirmSupervisedPayment} = await import("./customer-purchases");
      if (!await confirmSupervisedPayment(user)) {
        throw new PilotError(403,"supervised_publish_closed","Refresh the original payment with support. No publication was requested.");
      }
      assertSameCreatorCredential(session,workspaceSession(user));
      db.assertPublishOpen(user.id,app);
      await verifyLite(session,app.appId,true);
    }
    const readiness = await getDeploymentStatus(session, app.appId);
    if (!readiness.ok || readiness.json.app_id !== app.appId || readiness.json.capabilities?.deployment_tracking !== "request-v1" ||
        (db.boundedAgency && ((readiness.json.generation && readiness.json.generation.status !== "completed") ||
          readiness.json.status === "generating" || readiness.json.deployment?.environment === "production"))) {
      throw new PilotError(503, "publication_unavailable", "Publishing is not enabled for this workspace yet. No deployment was requested.");
    }
    if (db.boundedAgency) {
      const review = db.reviewedPublication(user.id,app);
      if (!review) throw new PilotError(403,"supervised_publish_closed","This publication needs a current approval. No request was sent.");
      fresh = await verifyAgencyDraft(req,user,session,app,{
        previewVerificationId:Number(review.expected_preview_verification_id), sourceDigest:review.expected_source_digest,
      });
      body = review;
    }
  }
  if (requireCustomer(req).id !== user.id) throw new PilotError(401, "session_ended", "Sign in again to publish.");
  await checkCreatorWrite(req, user);
  if (user.mode === "live") assertSameCreatorCredential(session, workspaceSession(user));
  if (db !== getCustomerStore()) accessChanged();
  // A revoked or expired agency approval takes precedence over the file deadline.
  if (preview) db.assertPublishOpen(user.id,app);
  preview?.assertPreviewServed(req,id,expectedJobId,reviewRef,fresh);
  const pending = db.reserveDeployment(user.id, app, user.mode === "live" && receiptsEnabled()
    ? operationIntent(user,session,"deploy",app.appId,body) : undefined);
  if (user.mode === "demo") {
    return publicWorkspaceApp(db.finishAppWrite(user.id, pending, {
      ...app, deployState: "demo", demoPublication: demoSnapshot(user, app),
      publishedUrl: `/api/workspace/apps/${app.id}/preview?published=1`, updatedAt: now(),
    }));
  }
  const key = db.receiptKey(pending);
  const result = await deployTracked(session, app.appId, key, body);
  if (!result.ok || result.json.tracking !== "request-v1" || !Number.isSafeInteger(result.json.deployment_id) ||
      result.json.deployment_id <= (pending.previousDeploymentId ?? 0)) {
    if (!result.ok && result.status >= 400 && result.status < 500 && ![408, 409].includes(result.status) &&
        consistentRefusal(pending, key, result.json)) {
      db.finishAppWrite(user.id, pending, app);
      throw new PilotError(result.status, "publication_rejected", db.boundedAgency
        ? "Publication was declined. Ask your agency to check the original request. Don’t pay or submit again."
        : "Publication was declined. Check this app and your workspace access before publishing again.");
    }
    throw new PilotError(502, "deployment_unconfirmed", "Publication was not confirmed. Refresh the app before attempting another request.");
  }
  return publicWorkspaceApp(db.finishAppWrite(user.id, pending, {
    ...pending, deploymentId: result.json.deployment_id, updatedAt: now(),
  }));
}

function demoSnapshot(user: CustomerRecord, {jobId, name, prompt, campaign, demoExample, demoBrand}: CustomerApp) {
  return {jobId, name, prompt, campaign, demoExample, demoBrand, ownerName: user.name};
}

function publishedDemo(user: CustomerRecord, app: CustomerApp) {
  if (app.demoPublication) return app.demoPublication;
  // Older saved demos only kept the publication flag and owner-only link.
  // Capture them before the first edit. A later draft is never a fallback.
  if (app.simulated && app.deployState === "demo" && app.publishedUrl && app.status?.status === "completed") {
    return demoSnapshot(user, app);
  }
}

export function demoPreview(user: CustomerRecord, id: string, published = false) {
  const saved = ownedApp(user, id);
  const app = published ? publishedDemo(user, saved)
    : saved.status?.status === "completed" ? demoSnapshot(user, saved) : undefined;
  if (user.mode !== "demo" || !saved.simulated || !app?.jobId) throw new PilotError(404, "preview_unavailable", "Demo preview unavailable.");
  if (app.campaign) return campaignPreview(app.campaign, app.demoBrand?.name);
  if (app.demoExample?.id === "tracker") return trackerPreview(app.prompt, app.demoBrand?.name);
  const example = examplePreview(app, app.demoBrand?.name, app.demoBrand?.mark);
  if (example) return example;
  const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(app.name)}</title><style>*{box-sizing:border-box}body{margin:0;font:16px/1.6 system-ui;background:#faf9f6;color:#232928;overflow-wrap:anywhere}.wrap{max-width:840px;margin:auto;padding:48px 24px}small{letter-spacing:.12em;text-transform:uppercase;color:#557466}h1{font-size:clamp(30px,6vw,48px);line-height:1.15;max-width:20ch}p{max-width:64ch}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;margin:36px 0}.card{padding:24px;background:white;border:1px solid #e3e7e1;border-radius:16px}.notice{border-top:1px solid #d4dcd5;padding-top:24px;color:#64726a;font-size:13px}</style><main class="wrap"><small>${escape(app.ownerName)} / sample app</small><h1>${escape(app.name)}</h1><p>${escape(app.prompt)}</p><div class="cards"><section class="card"><h2>Your idea</h2><p>A starting point for a useful customer experience.</p></section><section class="card"><h2>Your brand</h2><p>Customize the example builder for your audience.</p></section><section class="card"><h2>Your workspace</h2><p>Return to this saved example and try an edit.</p></section></div><p class="notice">Simulated preview using a fixed example template. No AI generation, credit charge or public deployment occurred.</p>${app.demoBrand ? `<p class="notice">Built with ${escape(app.demoBrand.name)} · Powered by Overskill</p>` : ""}</main></html>`;
}

function accessChanged(): never {
  throw new PilotError(409, "receipt_access_changed", "Workspace access changed. Refresh and check the original request again.");
}
function checkReceiptBinding(user:CustomerRecord, session:PilotSession, intent:ReceiptIntent) {
  const current = workspaceSession(user);
  if (user.mode !== "live" || !matchesBinding(intent, current) || !matchesBinding(intent, session) ||
      current.creatorBinding?.externalId !== user.externalCreatorId || session.creatorBinding?.externalId !== user.externalCreatorId ||
      current.creatorKey !== session.creatorKey || current.creatorBinding?.keyId !== session.creatorBinding?.keyId) accessChanged();
}
function operationIntent(user:CustomerRecord, session:PilotSession, kind:OperationKind, appId:string | undefined, body:object): ReceiptIntent {
  const binding = session.creatorBinding;
  if (!binding) return accessChanged();
  const intent = {kind,bindingId:binding.id,teamId:binding.teamId,payloadSha256:payloadHash(kind, appId, body)};
  checkReceiptBinding(user,session,intent);
  return intent;
}

// This changes local state only. The provider receives one creator-authenticated
// GET. A lapsed operator cannot initiate new work but an existing receipt is
// still readable by the current authorized creator.
export async function reconcileWorkspaceApp(req:Request, user:CustomerRecord, id:string) {
  const verifyUser = () => {
    if (requireCustomer(req,{mutation:true}).id !== user.id) accessChanged();
  };
  verifyUser();
  const db = getCustomerStore();
  const app = ownedApp(user,id);
  const {receipt,operationToken} = app;
  if (user.mode !== "live" || app.simulated || !receiptsEnabled() || !receipt || !operationToken ||
      (process.env.OPEN_OVERSKILL_HOSTED === "1" && isOperator(user))) {
    throw new PilotError(409,"receipt_unavailable","No matching pending request can be checked. Refresh your workspace.");
  }
  const pending = {...app,operationToken};
  const previous = app.priorConfirmed;
  const isDeploy = receipt.kind === "deploy";
  if (isDeploy) {
    if (!previous || app.deployState !== "queued" || app.deploymentId || previous.appId !== app.appId ||
        previous.jobId !== app.jobId || previous.id !== id) accessChanged();
  } else {
    if ((app.submissionState !== "pending" && app.submissionState !== "unknown") || app.jobId) accessChanged();
    if (receipt.kind === "edit") {
      if (!previous || previous.id !== id || previous.appId !== app.appId) accessChanged();
    } else if (receipt.kind !== "build" || previous || app.appId) accessChanged();
  }
  const session = workspaceSession(user);
  checkReceiptBinding(user,session,receipt);
  const key = db.receiptKey(pending);
  if (!key || !validBuildRequestId(key)) return accessChanged();
  const response = await getOperationReceipt(session, receipt.kind, key).catch(() => undefined);
  // Check the same cookie, binding, credential, and pending version after I/O.
  // The final store transaction also checks the lock and compares the row.
  verifyUser();
  checkReceiptBinding(user,session,receipt);
  if (!receiptsEnabled() || JSON.stringify(db.getApp(user.id,id)) !== JSON.stringify(pending)) {
    throw new PilotError(409,"workspace_changed","The request changed. Refresh your workspace to see the latest result.");
  }
  const ref = !isDeploy && pending.requestId ? {requestId:pending.requestId} : {};
  const hold = () => ({...ref,state:"held" as const,app:publicWorkspaceApp(pending)});
  if (!response?.ok || response.status !== 200) return hold();
  const resolution = resolveOperation(pending,receipt,key,response.json);
  if (resolution.state === "held") return hold();
  if (resolution.state === "rejected") {
    if (isDeploy) db.finishAppWrite(user.id,pending,previous!);
    else db.releaseBuild(user.id,receipt.day,pending);
    return {...ref,state:"rejected" as const,app:previous ? publicWorkspaceApp(previous) : null};
  }
  const updatedAt = now();
  let next:CustomerApp;
  if (resolution.target === "publication") {
    if (resolution.deploymentId <= (pending.previousDeploymentId ?? 0)) return hold();
    next = {...pending,deploymentId:resolution.deploymentId,updatedAt};
  } else {
    const {appId,jobId} = resolution;
    if (session.jobs.has(jobId) || (receipt.kind === "build" && session.apps.has(appId))) return hold();
    next = {...pending,appId,jobId,updatedAt,submissionState:"confirmed",
      status:{job_id:jobId,app_id:appId,status:"queued",progress:0,message:"Build queued",app:null,started_at:pending.updatedAt,completed_at:null}};
  }
  return {...ref,state:"accepted" as const,app:publicWorkspaceApp(db.finishAppWrite(user.id,pending,next))};
}
