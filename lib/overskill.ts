// Server-only adapter: keep partner credentials and generation orchestration in OverSkill.
// Live calls require an explicitly enabled local operator session.

import * as mock from "./mock-engine";
import { generationBody, payloadHash, trackedDeployBody, type DeploymentBody, type GenerationInput, type OperationKind, receiptsEnabled } from "./operation-receipt";
import { getCustomerStore } from "./customer-store";
import { isDemoMode, livePartnerSlug, requireLiveConfiguration, requireExternalCreatorId, PilotError, type PilotSession } from "./pilot-security";
import type {
  OverskillResult,
  ProvisionResponse,
  GenerateResponse,
  StatusResponse,
  DeployResponse,
  AppSummary,
  MessagesResponse,
} from "./types";

export const config = {
  apiBase: (process.env.OVERSKILL_API_BASE || "http://localhost:3000").replace(/\/+$/, ""),
  apiKey: process.env.OVERSKILL_PARTNER_API_KEY || "",
  partnerSlug: process.env.OVERSKILL_PARTNER_SLUG || "open-overskill",
  mockSetting: (process.env.OVERSKILL_MOCK || "1").toLowerCase(),
  // Origins the partner editor embeds the OverSkill preview from. Sent as
  // partner_frame_ancestors so the generated app's CSP allows the iframe.
  // https-only (FrameAncestorsPolicy rejects http/localhost).
  embedOrigins: (process.env.OVERSKILL_PARTNER_EMBED_ORIGINS || "")
    .split(/[\s,]+/)
    .filter(Boolean),
};

export function isMock(): boolean {
  return isDemoMode();
}

export function configInfo() {
  return {
    apiBase: safeApiOrigin(),
    partnerSlug: config.partnerSlug,
    hasKey: Boolean(config.apiKey),
    mock: isMock(),
    mockSetting: config.mockSetting,
    localPilot: true,
    callbacksEnabled: false,
    sessionRequired: !isMock(),
  };
}

function safeApiOrigin() {
  try { return new URL(config.apiBase).origin; }
  catch { return "Invalid API origin"; }
}

// ---- real HTTP client ------------------------------------------------------

function creatorKey(session: PilotSession): string {
  if (!session.creatorKey) throw new PilotError(409, "creator_required", "Provision a creator before making creator API calls.");
  return session.creatorKey;
}

async function real<T>(
  path: string,
  { method = "GET", body, key, idempotencyKey, receipt, operation, timeoutMs = 60_000 }: { method?: string; body?: unknown; key?: string; idempotencyKey?: string; receipt?: boolean; operation?: boolean; timeoutMs?: number } = {},
): Promise<OverskillResult<T>> {
  requireLiveConfiguration();
  if (!key) throw new PilotError(503, "credential_required", "A scoped API credential is required.");
  // Keep opt-in writes off legacy URLs even if a proxy drops the headers.
  // A missing route must never lead to an automatic retry on the old URL.
  const tracked = operation && idempotencyKey;
  const endpoint = tracked ? path + "/creator_operation_v1" : path;
  let res: Response;
  try {
    res = await fetch(`${config.apiBase}${endpoint}`, {
      method,
      headers: {
        "X-API-Key": key,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        // Checkout has a separate idempotency contract. Only the two builder
        // writes below opt into Core's creator operation receipts.
        ...(tracked ? { "X-Creator-Operation": "creator_operation_v1" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return {
      ok: false,
      status: 502,
      json: {
        error: "Could not reach OverSkill",
        hint: "Check the configured API connection. The pilot did not switch to demo mode.",
      } as T,
    };
  }

  if (receipt && res.ok) {
    const values = (name:string) => new Set(res.headers.get(name)?.toLowerCase().split(",").map(v=>v.trim()));
    const cache = values("cache-control"), vary = values("vary");
    if (!cache.has("no-store") || !cache.has("private") || cache.has("public") ||
        !vary.has("x-api-key") || !vary.has("idempotency-key")) {
      return {ok:false,status:502,json:{} as T};
    }
  }
  const text = await res.text();
  let json: T;
  try {
    json = (text ? JSON.parse(text) : {}) as T;
  } catch {
    return { ok: false, status: 502, json: { error: "Non-JSON response from OverSkill" } as T };
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return { ok: false, status: 502, json: { error: "Invalid response from OverSkill" } as T };
  return { ok: res.ok, status: res.status, json };
}

// ---- public surface --------------------------------------------------------

type CreatorInput = {
  name: string;
  userEmail?: string;
  apiKeyScope?: string;
} & (
  // Sandbox identity comes only from server configuration. A customer identity
  // must be accompanied by a synchronous, server-owned dispatch check.
  { externalCreatorId?: never; beforeCreate?: never } |
  { externalCreatorId: string; beforeCreate: () => true }
);

export async function provisionCreator(input: CreatorInput): Promise<OverskillResult<ProvisionResponse>> {
  if (isMock()) {
    return { ok: true, status: 201, mocked: true, json: mock.provision(input.name, input.userEmail) };
  }
  const { externalCreatorId: customerId, beforeCreate } = input;
  const externalCreatorId = customerId === undefined ? requireExternalCreatorId() : requireExternalCreatorId({ OVERSKILL_CREATOR_ID: customerId });
  // Older servers silently ignore unknown POST fields. Verify support with a
  // read before any creation so an undeployed contract cannot make duplicates.
  const capability = await real<{ creator_identity?: { version?: number; key_recovery?: string; onboarding_profile?: string } }>(
    "/api/v1/partner/creators/capabilities", { key: config.apiKey, timeoutMs: 5_000 },
  ).catch(error => {
    // A body stream can fail after receiving HTTP headers. No write has been
    // dispatched, so this is still a failed capability read.
    if (error instanceof PilotError) throw error;
    return null;
  });
  if (!capability?.ok || capability.status !== 200 || capability.json.creator_identity?.version !== 1 || capability.json.creator_identity.key_recovery !== "compare_and_swap") {
    throw new PilotError(503, "creator_identity_unavailable", "This API has not confirmed stable creator provisioning support. No workspace creation was requested. Check the backend rollout and partner access.");
  }
  if (capability.json.creator_identity.onboarding_profile !== "api_creator_paid_v1") {
    throw new PilotError(503, "creator_onboarding_unavailable", "Workspace setup is not available for this operator yet. No workspace was created. Ask the operator to finish connecting its API onboarding profile.");
  }
  if (customerId !== undefined && beforeCreate?.() !== true) {
    throw new PilotError(403, "creator_access_required", "Confirm workspace access before continuing.");
  }
  return real<ProvisionResponse>("/api/v1/partner/teams", {
    key: config.apiKey,
    method: "POST",
    body: {
      name: input.name,
      user_email: input.userEmail,
      external_creator_id: externalCreatorId,
      // An assertion, never a policy selector. Core must compare this with the
      // authenticated partner's current profile under its provisioning lock.
      expected_onboarding_profile: "api_creator_paid_v1",
      // The hosted API binds this stable partner-owned ID to one creator team.
      provision_user: true,
      generate_api_key: true,
      // Creator (child) keys are read_write, never full_access — enough for the
      // flow (generation:queue + apps:write for deploy) without delete/admin
      // perms. OverSkill caps this to [read_only, read_write] anyway (#5190).
      api_key_scope: input.apiKeyScope || "read_write",
    },
  });
}

export async function recoverCreatorKey(session: PilotSession): Promise<OverskillResult<ProvisionResponse>> {
  if (!session.creatorBinding || session.creatorKey || isMock()) throw new PilotError(409, "recovery_not_required", "There is no lost creator credential to recover in this session.");
  const binding = session.creatorBinding;
  return real<ProvisionResponse>(`/api/v1/partner/creators/${binding.id}/recover_api_key`, {
    key: config.apiKey, method: "POST", body: { expected_key_id: binding.keyId },
  });
}

export async function renewalSupported() {
  const result = await real<{creator_identity?: {version:number; onboarding_profile:string; key_renewal:string}}>(
    "/api/v1/partner/creators/capabilities", {key:config.apiKey});
  const identity = result.json.creator_identity;
  return result.ok && identity?.version === 1 && identity.onboarding_profile === "api_creator_paid_v1" && identity.key_renewal === "expired_only";
}

export async function renewExpiredKey(binding: NonNullable<PilotSession["creatorBinding"]>, email: string) {
  return real<ProvisionResponse>(`/api/v1/partner/creators/${binding.id}/renew_api_key`, {
    key:config.apiKey, method:"POST",
    body:{expected_key_id:binding.keyId, external_creator_id:binding.externalId, user_email:email},
  });
}

export async function getUsage(session: PilotSession): Promise<OverskillResult<unknown>> {
  if (isMock()) {
    const team = session.provisioned?.team as { id?: unknown } | undefined;
    return { ok: true, status: 200, mocked: true, json: { team_id: team?.id, credits: { balance: 500 } } };
  }
  return real<unknown>("/api/v1/usage", { key: creatorKey(session) });
}

/** Draft read-only meter. Never use the partner credential or retry automatically. */
export async function getCreatorUsage(session: PilotSession): Promise<OverskillResult<unknown>> {
  const key = creatorKey(session);
  // The simulator has no recorded ledger; exercise the labeled legacy fallback.
  if (isMock()) return { ok: false, status: 404, mocked: true, json: {} };
  return real<unknown>("/api/v1/creator_usage?period=30d", { key });
}

function approvedContinuation(session: PilotSession, stage: "edit" | "publish", appId: string, key: string | undefined, body: object) {
  if (!receiptsEnabled() || !key || !appId || !session.apps?.has(appId) || !session.creatorBinding ||
      !process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER) return false;
  const db = getCustomerStore();
  const creator = db.getCreator(session.id);
  return creator.key === session.creatorKey && creator.binding?.keyId === session.creatorBinding.keyId &&
    creator.binding?.id === session.creatorBinding.id && creator.binding?.teamId === session.creatorBinding.teamId &&
    db.agencyDispatchAllowed(session.id,stage,appId,key,payloadHash(stage === "publish" ? "deploy" : "edit",appId,body));
}

export async function generate(session: PilotSession, input: GenerationInput, idempotencyKey?: string): Promise<OverskillResult<GenerateResponse>> {
  if (isMock()) {
    return {
      ok: true,
      status: 202,
      mocked: true,
      json: mock.generate({
        prompt: input.prompt,
        appId: input.appId,
        name: input.name,
        partnerContext: input.partnerContext,
        attribution: input.attribution,
      }),
    };
  }
  const key = creatorKey(session);
  const partner = livePartnerSlug();
  if (!partner || input.attribution?.partner !== partner) {
    throw new PilotError(503, "attribution_unavailable", "Check the operator attribution before building.");
  }
  if (process.env.OPEN_OVERSKILL_DRAFT_ZONE !== undefined || input.requiredPreview || input.requiredModelPolicy ||
      process.env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER !== undefined || process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER !== undefined) {
    const bounded = process.env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER !== undefined ||
      process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER !== undefined;
    if (!receiptsEnabled() || !idempotencyKey || input.requiredPreview !== "inline_v1" ||
        (bounded && (input.requiredModelPolicy !== "lite_low_v1" || input.requestedModel !== "overskill-lite" ||
          input.thinkingEffort !== "low" || (input.appId &&
            !approvedContinuation(session,"edit",input.appId,idempotencyKey,generationBody(input,config)))))) {
      throw new PilotError(503, "draft_unavailable", "The private build configuration needs review. No request was sent.");
    }
  }
  return real<GenerateResponse>("/api/v1/generation_queue", {
    method: "POST", body: generationBody(input,config), key, idempotencyKey, operation: true,
  });
}

export async function getOperationReceipt(session: PilotSession, kind: OperationKind, key: string) {
  if (isMock() || session.mode !== "live" || !receiptsEnabled() || !session.creatorBinding ||
      !["build","edit","deploy"].includes(kind) ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key)) {
    throw new PilotError(409,"receipt_unavailable","No matching operation can be checked.");
  }
  return real<unknown>("/api/v1/creator_operation_receipts/"+kind, {
    key:creatorKey(session), idempotencyKey:key, receipt:true, timeoutMs:15_000,
  });
}

export async function getStatus(session: PilotSession, id: string): Promise<OverskillResult<StatusResponse>> {
  if (isMock()) {
    const s = mock.status(id);
    if (!s) return { ok: false, status: 404, mocked: true, json: { error: "Unknown job id" } as unknown as StatusResponse };
    return { ok: true, status: 200, mocked: true, json: s };
  }
  return real<StatusResponse>(`/api/v1/generation_queue/${encodeURIComponent(id)}`, { key: creatorKey(session) });
}

export async function getApp(session: PilotSession, appId: string): Promise<OverskillResult<AppSummary>> {
  if (isMock()) {
    const a = mock.getApp(appId);
    if (!a) return { ok: false, status: 404, mocked: true, json: { error: "Unknown app" } as unknown as AppSummary };
    return { ok: true, status: 200, mocked: true, json: a };
  }
  const result = await real<{ app: AppSummary }>(`/api/v1/managed_apps/${encodeURIComponent(appId)}?detailed=true`, { key: creatorKey(session) });
  return { ...result, json: result.json.app };
}

export interface AppDeploymentStatus {
  app_id: string;
  status?: string;
  generation?: {status: string} | null;
  capabilities?: { deployment_tracking?: string };
  deployment: { id: number; attempt_id?: number | null; environment: string; status: string; deployed_at: string | null; production_url?: string | null } | null;
  urls: { preview?: string | null; production?: string | null; editor?: string | null };
}
export async function getDeploymentStatus(session: PilotSession, appId: string, deploymentId?: number): Promise<OverskillResult<AppDeploymentStatus>> {
  const query = deploymentId === undefined ? "" : `?deployment_id=${encodeURIComponent(deploymentId)}`;
  return real(`/api/v1/managed_apps/${encodeURIComponent(appId)}/status${query}`, { key: creatorKey(session) });
}

/** Only call after the creator-scoped status advertises request-v1 tracking. */
export async function deployTracked(session: PilotSession, appId: string, idempotencyKey?: string,
  body:DeploymentBody = trackedDeployBody): Promise<OverskillResult<DeployResponse & { tracking?: string }>> {
  if ((process.env.OPEN_OVERSKILL_AGENCY_PILOT_BUYER !== undefined ||
       process.env.OPEN_OVERSKILL_AGENCY_PILOT_OFFER !== undefined || body !== trackedDeployBody) &&
      (!("expected_job_id" in body) || !approvedContinuation(session,"publish",appId,idempotencyKey,body))) {
    throw new PilotError(403,"supervised_publish_closed","No matching publication was reserved. No request was sent.");
  }
  return real(`/api/v1/managed_apps/${encodeURIComponent(appId)}/deploy`, {
    method: "POST", key: creatorKey(session), body, idempotencyKey, operation: true,
  });
}

/** The current creator's catalog. Purchase creation is a separate guarded contract. */
export async function getCreditPacks(session: PilotSession): Promise<OverskillResult<{ packs: Array<Record<string, unknown>> }>> {
  if (isMock()) return { ok: true, status: 200, mocked: true, json: { packs: [] } };
  return real("/api/v1/credit_packs", { key: creatorKey(session) });
}

export interface CreatorPackCapability {
  available: boolean; version: string; packs: Array<Record<string, unknown>>;
  readiness?: {version: string; ready: boolean; team_id: number; partner_team_id: number; return_origin: string};
}
export async function getCreatorPackCapability(session: PilotSession, required?: "agency_build_v1"): Promise<OverskillResult<CreatorPackCapability>> {
  const query = required ? "?required_readiness=" + required : "";
  return real("/api/v1/creator_credit_pack_checkouts/capabilities" + query, { key: creatorKey(session) });
}
export async function createCreatorPackPurchase(session: PilotSession, packId: string, idempotencyKey: string, price: number, credits: number, required?: "agency_build_v1"): Promise<OverskillResult<{ purchase: unknown }>> {
  return real("/api/v1/creator_credit_pack_checkouts", { method: "POST", key: creatorKey(session), idempotencyKey, body: { pack_id: packId, expected_price_cents: price, expected_total_credits: credits, ...(required ? {required_readiness: required} : {}) } });
}
export async function getCreatorPackPurchase(session: PilotSession, id: string, byKey = false): Promise<OverskillResult<{ purchase: unknown }>> {
  return real(`/api/v1/creator_credit_pack_checkouts/${byKey ? "by_key/" : ""}${encodeURIComponent(id)}`, { key: creatorKey(session) });
}

export async function deploy(session: PilotSession, appId: string): Promise<OverskillResult<DeployResponse>> {
  if (isMock()) {
    const d = mock.deploy(appId);
    const ok = !("error" in d);
    return { ok, status: ok ? 202 : 422, mocked: true, json: d as DeployResponse };
  }
  return real<DeployResponse>(`/api/v1/managed_apps/${encodeURIComponent(appId)}/deploy`, { method: "POST", key: creatorKey(session) });
}

// The generation chat transcript (assistant commentary + tool timeline) so the
// partner editor can render the build conversation.
export async function getMessages(session: PilotSession, id: string): Promise<OverskillResult<MessagesResponse>> {
  if (isMock()) {
    const m = mock.messages(id);
    if (!m) return { ok: false, status: 404, mocked: true, json: { error: "Unknown job id" } as unknown as MessagesResponse };
    return { ok: true, status: 200, mocked: true, json: m };
  }
  return real<MessagesResponse>(`/api/v1/generation_queue/${encodeURIComponent(id)}/messages`, { key: creatorKey(session) });
}

// Cheap auth probe: hit a read endpoint to confirm the partner key works.
export async function checkAuth(): Promise<OverskillResult<{ authenticated: boolean; apps?: unknown }>> {
  if (isMock()) {
    return { ok: true, status: 200, mocked: true, json: { authenticated: true } };
  }
  const res = await real<{ apps?: unknown }>("/api/v1/managed_apps?per_page=1", { key: config.apiKey });
  return { ...res, json: { authenticated: res.ok, apps: undefined } };
}

/** The operator key is never used for a creator's balance or generation. */
export function whiteLabelAccess() {
  // A slow entitlement lookup must not keep emergency access removal out of reach.
  return real<Record<string, unknown>>("/api/v1/partner/white_label", { key: config.apiKey, timeoutMs: 5_000 });
}

/** Read existing creator metadata only. This endpoint cannot create or rotate. */
export function lookupCreator(externalId: string, email: string) {
  return real<ProvisionResponse>("/api/v1/partner/creators/lookup", {
    method:"POST", key:config.apiKey, body:{external_creator_id:externalId, user_email:email},
  });
}

// Only the authenticated creator's key and saved app ID reach these endpoints.
type DomainRequest = {action:"list"} | {action:"detail"; domainId:number} | import("./app-domains-types").DomainChange;
export async function appDomains(session: PilotSession, appId: string, request: DomainRequest) {
  if (isMock() || session.mode !== "live" || !session.apps.has(appId) || !/^[a-zA-Z0-9_-]+$/.test(appId)) {
    throw new PilotError(404, "app_not_found", "App not found in your workspace.");
  }
  const base = "/api/v1/managed_apps/" + encodeURIComponent(appId) + "/custom_domains";
  const key = creatorKey(session);
  const call = (path: string, method: "GET" | "POST" | "DELETE", body?: unknown) =>
    real<Record<string, unknown>>(path, { method, key, body });
  if (request.action === "list") return call(base, "GET");
  if (request.action === "add") return call(base, "POST", { domain: request.domain });
  if (!Number.isSafeInteger(request.domainId) || request.domainId <= 0) throw new PilotError(400, "invalid_domain", "Select a saved domain.");
  const path = base + "/" + request.domainId;
  switch (request.action) {
    case "detail": return call(path, "GET");
    case "check": return call(path + "/check_status", "POST");
    case "primary": return call(path + "/set_primary", "POST");
    case "remove": return call(path, "DELETE");
    default: throw new PilotError(400, "invalid_domain", "Unknown domain action.");
  }
}
