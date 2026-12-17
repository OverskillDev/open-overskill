import { DEFAULT_WORKSPACE_LIMITS, MAX_WORKSPACE_APPS, getCustomerStore, type CustomerRecord, type TrackerChange, type TrackerReference } from "./customer-store";
import { builderConfig } from "./builder-config";
import { PilotError, readJsonEnvelope } from "./pilot-security";
import { encodeLogo, logoPixelLength, savedLogo } from "./agency-logo";
import { requireCustomer } from "./customer-auth";
import { hostedSubjects, operatorAccessState } from "./customer-configuration";
import { whiteLabelAccess, lookupCreator, recoverCreatorKey } from "./overskill";
import { acceptCreatorProvision, creatorCredentialExpiry, requireCurrentCreatorCredential } from "./creator-provisioning";
import type { PilotSession } from "./pilot-security";
import { isAccountReference, palettes, validBrandColor, type Settings } from "./white-label";
import { templateChange } from "./campaigns";
import { validPublicText } from "./quiz-template";

const defaults: Settings = {
  name: builderConfig.name, assistant: "Overskill", welcome: "Build software with words.",
  support: "support@overskill.com", mark: "", color: "grass", instructions: "", ...DEFAULT_WORKSPACE_LIMITS,
};
export function currentSettings(): Settings {
  const { logo: stored, ...settings } = getCustomerStore().operatorSettings().settings ?? defaults;
  const logo = savedLogo(stored);
  return logo ? {...settings, logo} : settings;
}

async function readChange(req: Request) {
  const {body, size} = await readJsonEnvelope(req, 12_000 + logoPixelLength);
  const upload = body.action === "settings" && typeof body.logoPixels === "string" && body.logoPixels.length === logoPixelLength;
  if (size > 12_000 + (upload ? logoPixelLength : 0)) throw new PilotError(413, "body_too_large", "Request body is too large.");
  if (body.action !== "settings" && Object.hasOwn(body, "logoPixels")) throw new PilotError(400, "invalid_action", "Save the logo with builder settings.");
  return body;
}

export function trackerReference(input: unknown): TrackerReference {
  if (!input || typeof input !== "object" || Array.isArray(input) || !("id" in input) || !("version" in input) ||
      !isAccountReference(input.id) || typeof input.version !== "number" || !Number.isSafeInteger(input.version) ||
      input.version < 1 || Object.keys(input).length !== 2) {
    throw new PilotError(400, "invalid_tracker", "Choose a tracker and its current version.");
  }
  return {id:input.id, version:input.version};
}

// Save only reusable text. Client names, app IDs and prompts belong to each
// client's own copy. Leave room for “Sample Client” in the 60-character brief.
function trackerChange(body: Record<string, unknown>): TrackerChange {
  const keys = ["action", "revision", "id", "version"];
  if (body.action === "tracker") keys.push("title", "steps", "recipients");
  if (Object.keys(body).some(key => !keys.includes(key))) {
    throw new PilotError(400, "invalid_tracker", "Use only the listed tracker fields.");
  }
  const {id, version, title, steps, recipients} = body;
  if (body.action === "withdraw_tracker") return {action: "withdraw_tracker", reference: trackerReference({id, version})};
  const reference = "id" in body || "version" in body ? trackerReference({id, version}) : undefined;
  if (typeof title !== "string" || !validPublicText(title, 47) || !Array.isArray(steps) || steps.length < 2 || steps.length > 6 ||
      steps.some(step => typeof step !== "string" || !validPublicText(step, 90)) ||
      new Set(steps.map(step => step.trim().toLowerCase())).size !== steps.length) {
    throw new PilotError(400, "invalid_tracker", "Use a plain title up to 47 characters and 2 to 6 different steps of up to 90 characters each.");
  }
  if (!Array.isArray(recipients) || recipients.length < 1 || recipients.length > 2 ||
      !recipients.every(isAccountReference) || new Set(recipients).size !== recipients.length) {
    throw new PilotError(400, "invalid_audience", "Select one or two different demo clients.");
  }
  return {action: "tracker", reference, title: title.trim(), steps: steps.map(step => step.trim()), recipients};
}

export function isOperator(user: CustomerRecord) {
  if (user.mode === "demo") return user.issuer === "urn:open-overskill:local-demo" && user.subject === "alice";
  return user.emailVerified && user.issuer === process.env.OPEN_OVERSKILL_OIDC_ISSUER &&
    !!process.env.OPEN_OVERSKILL_ADMIN_SUBJECT && user.subject === process.env.OPEN_OVERSKILL_ADMIN_SUBJECT;
}
async function access(user: CustomerRecord) {
  if (user.mode === "demo") return {status:"active", plan:"demo"};
  const expected = process.env.OPEN_OVERSKILL_PARENT_TEAM_ID;
  const unavailable = new PilotError(503,"operator_access_unknown","Cannot verify this installation’s plan and activation. Check the operator workspace ID and connection. Contact support before paying again.");
  if (!expected || !/^[1-9]\d*$/.test(expected)) throw unavailable;
  const {ok, json: info} = await whiteLabelAccess();
  const accessState = ok && operatorAccessState(info, expected);
  if (!accessState || user.issuer !== process.env.OPEN_OVERSKILL_OIDC_ISSUER) throw unavailable;
  const {status, plan, upgradeUrl} = accessState;
  if (status === "active") getCustomerStore().checkInstallation(expected, user.issuer, true);
  return {status, plan, teamId: info.team_id, upgradeUrl};
}

// A client needs to know whether the builder can accept work. Keep plan,
// workspace ID, upgrade links and approval details in the operator console.
export type BuilderAccess = "active" | "inactive" | "unknown";
export async function creatorBuilderAccess(user: CustomerRecord): Promise<BuilderAccess> {
  if (process.env.OPEN_OVERSKILL_HOSTED === "1" && isOperator(user)) return "inactive";
  // Keep the original loopback-only integration sandbox usable without an operator.
  if (user.mode === "live" && (process.env.OPEN_OVERSKILL_HOSTED === "1" || process.env.OPEN_OVERSKILL_PARENT_TEAM_ID ||
      process.env.OPEN_OVERSKILL_ADMIN_SUBJECT || getCustomerStore().operatorSettings().revision)) {
    try { return (await access(user)).status === "active" ? "active" : "inactive"; }
    catch { return "unknown"; }
  }
  return "active";
}

export async function checkCreatorWrite(req: Request, user: CustomerRecord) {
  if (process.env.OPEN_OVERSKILL_HOSTED === "1" && isOperator(user)) {
    throw new PilotError(403, "administrator_only", "Sign in with an approved creator account to use a workspace.");
  }
  const status = await creatorBuilderAccess(user);
  if (requireCustomer(req).id !== user.id) throw new PilotError(401,"session_ended","Sign in again to continue.");
  if (status === "unknown") throw new PilotError(503,"operator_access_unknown","We couldn’t verify builder access. Refresh access before trying again.");
  if (status !== "active") throw new PilotError(403,"operator_inactive","This builder is read-only. Contact the administrator before starting new work.");
  getCustomerStore().assertActiveCreator(user.id);
}

function validate(value: unknown): Settings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PilotError(400,"invalid_settings","Provide builder settings.");
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => key !== "customColor" && !Object.hasOwn(defaults,key))) throw new PilotError(400,"invalid_settings","Unknown builder setting.");
  function field(key: string, length: number, optional = false) {
    const s = data[key];
    if (typeof s !== "string" || (!optional && !s.trim()) || s.length > length || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s)) {
      throw new PilotError(400,"invalid_setting",`Check ${key}. Use up to ${length} characters on one line.`);
    }
    return s.trim();
  }
  function limit(key: string, max: number) {
    const n = data[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > max) throw new PilotError(400,"invalid_limit",`Enter a whole number between 1 and ${max} for ${key}.`);
    return n;
  }
  const color = field("color",10);
  if (data.customColor !== undefined && !validBrandColor(data.customColor)) {
    throw new PilotError(400,"invalid_brand","Use a six-digit hex color beginning with #.");
  }
  const support = field("support",160);
  if (!Object.hasOwn(palettes,color) || !/^[a-z0-9._+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/i.test(support)) throw new PilotError(400,"invalid_brand","Choose a palette and enter a valid support email.");
  return {name:field("name",36), welcome:field("welcome",80), assistant:field("assistant",28),
    mark:field("mark",3,true), support, color:color as Settings["color"],
    ...(data.customColor ? {customColor:data.customColor.toLowerCase()} : {}), instructions:field("instructions",500,true),
    appLimit:limit("appLimit",MAX_WORKSPACE_APPS), dailyLimit:limit("dailyLimit",1000)};
}

function eligibleForRecovery(actor: CustomerRecord, creator?: CustomerRecord): creator is CustomerRecord & { email: string } {
  return actor.mode === "live" && creator?.mode === "live" && !!creator.emailVerified && !!creator.email &&
    creator.issuer === actor.issuer && (process.env.OPEN_OVERSKILL_HOSTED !== "1" ||
      (hostedSubjects().includes(creator.subject) && getCustomerStore().hasInvitation(creator.subject)));
}

async function reconcile(req: Request, actor: CustomerRecord, target: string, action: "lookup" | "recover", revision: number) {
  const db = getCustomerStore();
  const creator = db.getCustomer(target);
  const prior = db.getCreator(target);
  const checkRenewal = action === "lookup" && prior.state === "ready" && prior.renewalStarted && prior.binding &&
    creatorCredentialExpiry(prior.provisioned).expired;
  if (!eligibleForRecovery(actor, creator) || (action === "recover" && db.needsLookup(target)) ||
      (!checkRenewal && (prior.state !== "recovery_required" || prior.key)) || db.operatorSettings().revision !== revision) {
    throw new PilotError(409,"recovery_unavailable","Check the account and current recovery state before continuing.");
  }
  db.assertActiveCreator(target);
  if (action === "recover") {
    if (!prior.binding || !prior.provisioned) throw new PilotError(409,"binding_required","Check the existing workspace first.");
    requireCurrentCreatorCredential(prior.provisioned);
  }
  const lock = db.claimOperation(target,"credential-recovery");
  if (!lock) throw new PilotError(409,"recovery_pending","Recovery is already in progress. Ask support to check its status.");
  try {
    const session: PilotSession = {id:target,expiresAt:0,mode:"live",tokenHash:"",apps:new Set(),jobs:new Set(),creatorBinding:prior.binding};
    if (checkRenewal && prior.binding) session.creatorBinding={...prior.binding,expiresAt:undefined};
    // Even a dropped rotation response can mean the previous key was revoked.
    // Leave the account lookup-only until a verified reply is committed.
    if (!checkRenewal && prior.binding) db.claimOperation(target,"credential-review");
    db.logRecovery(actor.id,target,action === "lookup" ? "Checked binding" : "Requested lost-key recovery");
    const result = action === "lookup" ? await lookupCreator(creator.externalCreatorId,creator.email) : await recoverCreatorKey(session);
    const current = db.getCustomer(target);
    const operator = requireCustomer(req,{mutation:true});
    if (operator.id !== actor.id || !isOperator(operator) || !eligibleForRecovery(operator,current) ||
        current.email !== creator.email || current.externalCreatorId !== creator.externalCreatorId ||
        db.operatorSettings().revision !== revision) {
      throw new PilotError(409,"recovery_unavailable","Account access changed. Refresh and check the original account again.");
    }
    db.assertActiveCreator(target);
    if (!result.ok || (action === "lookup" ? result.json.replayed !== true || result.json.api_key?.key !== null :
        result.json.replayed !== false || result.json.api_key?.recovery_required !== false)) {
      throw new PilotError(409,"recovery_unconfirmed","No access change confirmed. Check the original account with support before retrying.");
    }
    acceptCreatorProvision(session,result.json,false,action === "recover",creator.externalCreatorId);
    if (action === "lookup") db.recordMissingKey(target,session.creatorBinding!,session.provisioned!);
    else {
      db.saveCreator(target,{key:session.creatorKey!,binding:session.creatorBinding,provisioned:session.provisioned!});
      db.clearLookupRequirement(target);
      db.logRecovery(actor.id,target,"Recovered missing credential");
    }
  } finally { db.releaseOperation(target,"credential-recovery",lock); }
}

export async function operatorRequest(req: Request) {
  const write = req.method === "POST";
  const user = requireCustomer(req,{mutation: write});
  if (!isOperator(user)) throw new PilotError(403,"operator_required","Sign in as the designated administrator for this installation.");
  const page = Number(new URL(req.url).searchParams.get("page") || 0);
  if (!Number.isInteger(page) || page < 0 || page > 1000000) throw new PilotError(400,"invalid_page","Invalid page number.");
  const body = write ? await readChange(req) : undefined;
  const db = getCustomerStore();
  if ((body?.action === "tracker" || body?.action === "withdraw_tracker") && user.mode !== "demo") {
    throw new PilotError(400, "invalid_action", "Tracker templates are only available in the local demo.");
  }
  const invitation = body?.action === "invitation" && typeof body.ref === "string" && typeof body.active === "boolean" &&
    Object.keys(body).every(key=>["action","revision","ref","active"].includes(key))
    ? {action:"invitation" as const, ref:body.ref, active:body.active} : undefined;
  // The verified installation owner must still be able to close access when
  // billing is unavailable. No other write is permitted without an active plan.
  const removal = invitation && !invitation.active && body && db.invitationReport() ? invitation : undefined;
  const recheck = () => {
    const current = requireCustomer(req,{mutation:write});
    if (current.id !== user.id || !isOperator(current)) throw new PilotError(401,"session_ended","Sign in again.");
  };
  if (removal && body) {
    recheck();
    if (typeof body.revision !== "number" || !Number.isSafeInteger(body.revision)) {
      throw new PilotError(400,"revision_required","Reload the latest settings.");
    }
    db.updateOperator(user.id,body.revision,removal);
  }
  let result;
  try { result = await access(user); }
  catch (error) {
    if ((write && !removal) || !db.invitationReport()) throw error;
    result = {status:"unavailable",plan:null};
  }
  recheck();
  const recovery = db.restoredPilot ? {restoredPilot:true as const} : {};
  if (result.status !== "active") {
    if (write && !removal) throw new PilotError(403,"operator_inactive","Activate this builder before making changes.");
    const available = db.invitationReport();
    if (!available) return {...result, ...recovery};
    const invitations = available.filter(slot => slot.active).map(({label,ref})=>({label,ref,active:true}));
    return {...result, ...recovery, revision:db.operatorSettings().revision, invitations};
  }
  let matchPage: number | undefined;
  if (body && !removal) {
    const revision = body.revision;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision)) throw new PilotError(400,"revision_required","Reload the latest settings.");
    if (body.action === "find_account") {
      // Use the protected request body so support references stay out of URLs.
      if (!isAccountReference(body.target) || Object.keys(body).some(key=>!["action","target","revision"].includes(key))) {
        throw new PilotError(400,"invalid_reference","Paste the full account reference from Credits & account.");
      }
      matchPage = body.target === user.id ? undefined : db.accountPage(body.target);
      if (matchPage === undefined) throw new PilotError(404,"account_not_found","No client matches that reference in this builder.");
    } else if (body.action === "settings") {
      const next = validate(body.settings);
      // Ordinary saves preserve the stored mark. Only an explicit null removes it.
      const logo = !Object.hasOwn(body, "logoPixels") ? currentSettings().logo :
        body.logoPixels === null ? undefined : encodeLogo(body.logoPixels);
      if (logo) next.logo = logo;
      db.updateOperator(user.id, revision, next);
    } else if (body.action === "template" || body.action === "extend_audience" || body.action === "withdraw") {
      db.updateOperator(user.id,revision,templateChange(body));
    } else if (body.action === "tracker" || body.action === "withdraw_tracker") {
      db.updateOperator(user.id,revision,trackerChange(body));
    }
    else if (invitation) db.updateOperator(user.id,revision,invitation);
    else if ((body.action === "lookup" || body.action === "recover") && typeof body.target === "string") {
      await reconcile(req,user,body.target,body.action,revision);
      requireCustomer(req,{mutation:true});
    }
    else if (body.action === "access" && typeof body.target === "string" && typeof body.paused === "boolean") {
      db.updateOperator(user.id,revision,{target:body.target,paused:body.paused});
    } else throw new PilotError(400,"invalid_action","Unknown administration action.");
  }
  const report = db.operatorReport(matchPage ?? page);
  if (matchPage !== undefined && !report.members.some(member=>member.id===body?.target)) {
    throw new PilotError(409,"directory_changed","Accounts changed. Reload and find the client again.");
  }
  for (const member of report.members) {
    const creator = db.getCreator(member.id);
    const expiry = creatorCredentialExpiry(creator.provisioned);
    member.expiresAt = expiry.expiresAt;
    if (expiry.expired) member.state = "expired";
    if (member.paused || !eligibleForRecovery(user,db.getCustomer(member.id))) continue;
    if (expiry.expired && creator.state==="ready" && creator.renewalStarted) member.recovery = "lookup";
    else if (!expiry.expired && creator.state === "recovery_required" && !creator.key)
      member.recovery = creator.binding && !db.needsLookup(member.id) ? "recover" : "lookup";
  }
  const invitations = db.invitationReport();
  return {...result,...recovery,...(matchPage === undefined ? {} : {matchPage}),...db.operatorSettings(),settings:currentSettings(),templates:db.templates(),...report,
    ...(user.mode === "demo" && {trackers:db.trackers()}),
    ...(invitations ? {invitations} : {})};
}
