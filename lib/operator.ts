import { getCustomerStore, type CustomerRecord } from "./customer-store";
import { builderConfig } from "./builder-config";
import { PilotError, readJsonObject } from "./pilot-security";
import { requireCustomer } from "./customer-auth";
import { whiteLabelAccess, lookupCreator, recoverCreatorKey } from "./overskill";
import { acceptCreatorProvision, creatorCredentialExpiry, requireCurrentCreatorCredential } from "./creator-provisioning";
import type { PilotSession } from "./pilot-security";
import { palettes, type Settings } from "./white-label";

const defaults: Settings = {
  name: builderConfig.name, assistant: "Overskill", welcome: "Build software with words.",
  support: "support@overskill.com", mark: "", color: "grass", instructions: "", appLimit: 100, dailyLimit: 50,
};
export const currentSettings = () => getCustomerStore().operatorSettings().settings ?? defaults;

export function isOperator(user: CustomerRecord) {
  if (user.mode === "demo") return user.issuer === "urn:open-overskill:local-demo" && user.subject === "alice";
  return user.emailVerified && user.issuer === process.env.OPEN_OVERSKILL_OIDC_ISSUER &&
    !!process.env.OPEN_OVERSKILL_ADMIN_SUBJECT && user.subject === process.env.OPEN_OVERSKILL_ADMIN_SUBJECT;
}
async function access(user: CustomerRecord) {
  if (user.mode === "demo") return {status:"active", plan:"demo"};
  const expected = process.env.OPEN_OVERSKILL_PARENT_TEAM_ID;
  const unavailable = new PilotError(503,"operator_access_unknown","Cannot verify this installation’s plan and activation. Check the operator workspace ID and connection.");
  if (!expected || !/^[1-9]\d*$/.test(expected)) throw unavailable;
  const {ok, json: info} = await whiteLabelAccess();
  if (!ok || info.version !== 1 || !Number.isSafeInteger(info.team_id) || String(info.team_id) !== expected) throw unavailable;
  const plan = info.plan === "ultra" || info.plan === "enterprise" ? info.plan : null;
  const status = info.status;
  const valid = (status === "active" && plan && info.entitled === true && info.provisioning_enabled === true) ||
    (status === "approval_required" && plan && info.entitled === true && info.provisioning_enabled === false) ||
    (status === "contact_sales" && !plan && info.entitled === false);
  if (!valid || user.issuer !== process.env.OPEN_OVERSKILL_OIDC_ISSUER) throw unavailable;
  if (status === "active") getCustomerStore().checkInstallation(expected, user.issuer, true);
  const allowed = ["https://www.overskill.com/account/billing", "https://www.overskill.com/checkout?billing=monthly&plan=ultra_s1_25k_monthly"];
  const upgradeUrl = status === "contact_sales" && allowed.includes(String(info.upgrade_url)) ? String(info.upgrade_url) : undefined;
  return {status, plan, teamId: info.team_id, upgradeUrl};
}

export async function checkCreatorWrite(req: Request, user: CustomerRecord) {
  const db = getCustomerStore();
  // Keep the original loopback-only integration sandbox usable without an operator.
  if (user.mode === "live" && (process.env.OPEN_OVERSKILL_HOSTED === "1" || process.env.OPEN_OVERSKILL_PARENT_TEAM_ID ||
      process.env.OPEN_OVERSKILL_ADMIN_SUBJECT || db.operatorSettings().revision)) {
    if ((await access(user)).status !== "active") throw new PilotError(403,"operator_inactive","This builder is awaiting activation. Contact its administrator before starting new work.");
  }
  if (requireCustomer(req).id !== user.id) throw new PilotError(401,"session_ended","Sign in again to continue.");
  db.assertActiveCreator(user.id);
}

function validate(value: unknown): Settings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PilotError(400,"invalid_settings","Provide builder settings.");
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => !Object.hasOwn(defaults,key))) throw new PilotError(400,"invalid_settings","Unknown builder setting.");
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
  const support = field("support",160);
  if (!Object.hasOwn(palettes,color) || !/^[a-z0-9._+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/i.test(support)) throw new PilotError(400,"invalid_brand","Choose a palette and enter a valid support email.");
  return {name:field("name",36), welcome:field("welcome",80), assistant:field("assistant",28),
    mark:field("mark",3,true), support, color:color as Settings["color"], instructions:field("instructions",500,true),
    appLimit:limit("appLimit",100), dailyLimit:limit("dailyLimit",1000)};
}

async function reconcile(actor: CustomerRecord, target: string, action: "lookup" | "recover", revision: number) {
  const db = getCustomerStore();
  const creator = db.getCustomer(target);
  const prior = db.getCreator(target);
  const checkRenewal = action === "lookup" && prior.state === "ready" && prior.renewalStarted && prior.binding &&
    creatorCredentialExpiry(prior.provisioned).expired;
  if (actor.mode !== "live" || !creator?.emailVerified || !creator.email || creator.issuer !== actor.issuer ||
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
    db.logRecovery(actor.id,target,action === "lookup" ? "Checked binding" : "Requested lost-key recovery");
    const result = action === "lookup" ? await lookupCreator(creator.externalCreatorId,creator.email) : await recoverCreatorKey(session);
    if (!result.ok || (action === "lookup" && (result.json.replayed !== true || result.json.api_key?.key !== null))) {
      throw new PilotError(409,"recovery_unconfirmed","No access change confirmed. Check the original account with support before retrying.");
    }
    acceptCreatorProvision(session,result.json,false,action === "recover",creator.externalCreatorId);
    if (action === "lookup") db.recordMissingKey(target,session.creatorBinding!,session.provisioned!);
    else {
      db.saveCreator(target,{key:session.creatorKey!,binding:session.creatorBinding,provisioned:session.provisioned!});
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
  const body = write ? await readJsonObject(req, 6000) : undefined;
  const result = await access(user);
  if (requireCustomer(req,{mutation: write}).id !== user.id) throw new PilotError(401,"session_ended","Sign in again.");
  if (result.status !== "active") {
    if (write) throw new PilotError(403,"operator_inactive","Activate this builder before making changes.");
    return result;
  }
  const db = getCustomerStore();
  if (body) {
    const revision = body.revision;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision)) throw new PilotError(400,"revision_required","Reload the latest settings.");
    if (body.action === "settings") db.updateOperator(user.id,revision,validate(body.settings));
    else if ((body.action === "lookup" || body.action === "recover") && typeof body.target === "string") {
      await reconcile(user,body.target,body.action,revision);
      requireCustomer(req,{mutation:true});
    }
    else if (body.action === "access" && typeof body.target === "string" && typeof body.paused === "boolean") {
      db.updateOperator(user.id,revision,{target:body.target,paused:body.paused});
    } else throw new PilotError(400,"invalid_action","Unknown administration action.");
  }
  const report = db.operatorReport(page);
  for (const member of report.members) {
    const creator = db.getCreator(member.id);
    const expiry = creatorCredentialExpiry(creator.provisioned);
    member.expiresAt = expiry.expiresAt;
    if (expiry.expired) {
      member.state = "expired";
      if (creator.state==="ready" && creator.renewalStarted && !member.paused) member.recovery = "lookup";
    }
    else if (creator.state === "recovery_required" && !creator.key && !member.paused) member.recovery = creator.binding ? "recover" : "lookup";
  }
  return {...result,...db.operatorSettings(),settings:currentSettings(),...report};
}
