// Private server adapter for creator_operation_v1. Recovery performs one read,
// never a retry. Keep this opt-in until the corresponding Core contract ships.
import { createHash } from "node:crypto";
import type { WhiteLabel } from "./types";
import type { PilotSession } from "./pilot-security";
import type { CustomerApp } from "./customer-store";
import type { SupervisedOffer } from "./customer-configuration";

export type OperationKind = "build" | "edit" | "deploy";
export type ReceiptIntent = {
  kind: OperationKind; bindingId: number; teamId: number; payloadSha256: string;
};
export type SavedIntent = ReceiptIntent & { encryptedKey: string; day: string };
export type GenerationInput = {
  prompt: string; appId?: string; name?: string; partnerContext?: string;
  attribution?: WhiteLabel; thinkingEffort?: string; requestedModel?: "overskill-lite";
  requiredPreview?: "inline_v1"; requiredModelPolicy?: "lite_low_v1";
};

export function generationBody(input: GenerationInput, config: {embedOrigins:string[];partnerSlug:string} = {embedOrigins:[],partnerSlug:"open-overskill"}) {
  return {
    prompt: input.prompt, name: input.name,
    partner_context: input.partnerContext,
    partner_attribution: input.attribution,
    partner_frame_ancestors: config.embedOrigins,
    // These are preconditions on the operator's existing enrollment. Include
    // them in the request digest so an older service must reject this request.
    ...(input.requiredPreview ? {required_preview:input.requiredPreview} : {}),
    ...(input.requiredModelPolicy ? {required_model_policy:input.requiredModelPolicy} : {}),
    ...(input.requestedModel && !input.appId ? {ai_model: input.requestedModel} : {}),
    thinking_effort: input.thinkingEffort,
    metadata: { partner: input.attribution?.partner || config.partnerSlug },
    ...(input.appId ? {app_id:input.appId} : {}),
  };
}
export const trackedDeployBody = Object.freeze({track_deployment:true});
// The private offer records the revision the buyer reviewed. Never replace
// it with values from a later grant, even when the job ID is unchanged.
export function reviewedDeployment(offer: SupervisedOffer) {
  const {expectedJobId:job, expectedPreviewVerificationId:id, expectedSourceDigest:digest} = offer;
  if (offer.stage !== "publish" || !offer.previewReviewed || !job || !id || !digest) return;
  return Object.freeze({
    ...trackedDeployBody, expected_job_id:job,
    // The receipt canonicalizer accepts strings and booleans, no numbers.
    expected_preview_verification_id:String(id), expected_source_digest:digest,
  });
}
export type ReviewedDeployment = NonNullable<ReturnType<typeof reviewedDeployment>>;
export type DeploymentBody = typeof trackedDeployBody | ReviewedDeployment;
export const receiptsEnabled = () => process.env.OPEN_OVERSKILL_OPERATION_RECEIPTS === "1";
const hash = (value:string) => createHash("sha256").update(value,"utf8").digest("hex");
const positive = (v:unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const identifier = (v:unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(v);

// Digest the exact JSON data sent by the adapter. The object field names here
// are ASCII. Preserve text, omitted properties, nulls and array order.
export function payloadHash(kind: OperationKind, appId: string | undefined, body: object) {
  return hash(JSON.stringify([kind, appId ?? null, body], (_k,v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(key => [key,v[key]])) : v));
}

export function matchesBinding(intent: ReceiptIntent, session: PilotSession) {
  const binding = session.creatorBinding;
  const workspace = session.provisioned?.team as {id?:unknown} | undefined;
  return !!binding && positive(binding.id) && positive(binding.keyId) && positive(binding.teamId) &&
    intent.bindingId === binding.id && intent.teamId === binding.teamId && workspace?.id === binding.teamId;
}

type Resolution = {state:"held"} | {state:"rejected"} | {state:"accepted";target:"job";appId:string;jobId:string} |
  {state:"accepted";target:"publication";deploymentId:number};
const held = {state:"held"} as const;

// Apply the same rule to the initial refusal and a later receipt lookup.
// A queue acknowledgement alongside a rejection is ambiguous, even on 4xx.
function indicatesDispatch(reply: Record<string, unknown>) {
  return reply.success === true || reply.status_url != null || reply.tracking != null ||
    (typeof reply.status === "string" && ["accepted", "queued", "processing", "in_progress", "completed", "published"].includes(reply.status));
}

export function consistentRefusal(pending: CustomerApp, key: string | undefined, body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const reply = body as Record<string, unknown>;
  // A partial receipt must not be downgraded to a plain error.
  if ("schema" in reply || "key_sha256" in reply || "payload_sha256" in reply) {
    return !!pending.receipt && !!key && resolveOperation(pending, pending.receipt, key, reply).state === "rejected";
  }
  // An error may name the existing app, but may not identify new work.
  return !indicatesDispatch(reply) && (reply.state == null || reply.state === "rejected") &&
    (reply.app_id == null || (!!pending.appId && reply.app_id === pending.appId)) &&
    reply.job_id == null && reply.message_id == null && reply.deployment_id == null;
}

// Only the exact, previously saved operation can settle a hold. Neither a
// missing GET result nor the status of a prior deployment constitutes proof.
export function resolveOperation(pending: CustomerApp, intent: SavedIntent, key: string, value: unknown): Resolution {
  if (!value || typeof value !== "object" || Array.isArray(value)) return held;
  const r = value as Record<string, unknown>;
  if (r.schema !== "creator_operation_v1" || r.kind !== intent.kind || r.key_sha256 !== hash(key) ||
      r.binding_id !== intent.bindingId || r.team_id !== intent.teamId || r.payload_sha256 !== intent.payloadSha256 ||
      !/^[a-f0-9]{64}$/.test(intent.payloadSha256)) return held;
  const {app_id:app, job_id:job, message_id:message, deployment_id:deployment} = r;
  if (r.state === "rejected") {
    const noApp = app === null || (intent.kind !== "build" && app === pending.appId);
    return noApp && !indicatesDispatch(r) && job === null && message === null && deployment === null ? {state:"rejected"} : held;
  }
  if (r.state !== "accepted" || !identifier(app) || (intent.kind !== "build" && app !== pending.appId)) return held;
  if (intent.kind === "deploy") {
    return positive(deployment) && job === null && message === null && deployment !== pending.priorConfirmed?.deploymentId
      ? {state:"accepted",target:"publication",deploymentId:deployment} : held;
  }
  if (deployment !== null || !positive(message) || (job !== null && !identifier(job))) return held;
  const jobId = job ?? String(message);
  if (pending.priorConfirmed?.jobId === jobId || pending.priorConfirmed?.jobId === String(message)) return held;
  return {state:"accepted",target:"job",appId:app,jobId};
}
