// One hosted builder process. No handoff, creator key or draft session is
// persisted into backups. Restarting the process requires a fresh handoff.
import { createHash, randomBytes } from "node:crypto";
import process from "node:process";
import { customerResponse, draftSessionHash, draftSessionUser } from "./customer-auth";
import { hostedConfiguration } from "./customer-configuration";
import { ownedApp, workspaceSession } from "./customer-workspace";
import { getCustomerStore, type CustomerRecord } from "./customer-store";
import { draftFile, draftPath, type DraftRevision, type PublicationWindow } from "./draft-origin";
import { PilotError, readJsonObject } from "./pilot-security";

type Scope = {
  session:string; user:string; project:string; app:string; job:string; keyHash:string;
  binding:number; team:number; keyId:number; origin:string; builder:string;
  review?:DraftRevision;
  approvalDeadline?:number;
};
type Grant = {scope:Scope; expires:number; browser?:string; reviewHash?:string; served?:boolean; window?:PublicationWindow|null};
type Incoming = {method:string; origin:string; path:string; cookie:string; value?:string};
type Bridge = {builder:string; zone:string; dispatch?:typeof dispatch; reviewed?:typeof reviewed};
const nonce=()=>randomBytes(32).toString("base64url");
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const preparation="__Host-draft-pair", access="__Host-draft-view";
const challenges=new Map<string,Grant>(), tickets=new Map<string,Grant>(), sessions=new Map<string,Grant>();

function refuse():never {
  throw new PilotError(409,"draft_unavailable","Open your latest completed project and try the preview again.");
}
function listener() {
  const config=hostedConfiguration();
  const bridge:Bridge|undefined=Reflect.get(process,Symbol.for("open-overskill.draft-listener.v1"));
  if (!config.draftZone || !bridge || bridge.builder!==config.origin.origin || bridge.zone!==config.draftZone ||
      (bridge.dispatch && bridge.dispatch!==dispatch)) refuse();
  bridge.dispatch=dispatch;
  bridge.reviewed=reviewed;
  return config;
}

// The preview and workspace routes can live in separate Next bundles. Keep
// the records with the draft listener that actually served the page.
function reviewed(session:string, project:string, job:string, reference:string) {
  const hash=digest(reference);
  for (const grant of sessions.values()) {
    const scope=grant.scope;
    if (grant.served && grant.reviewHash===hash && scope.review && scope.session===session &&
        scope.project===project && scope.job===job) {
      current(grant);
      return {window:grant.window ?? null, approvalDeadline:scope.approvalDeadline};
    }
  }
}

function servedReview(req:Request, project:string, job:string, reference?:string) {
  const bridge:Bridge|undefined=Reflect.get(process,Symbol.for("open-overskill.draft-listener.v1"));
  const record=reference && bridge?.reviewed?.(draftSessionHash(req),project,job,reference);
  if (record && typeof record==="object") return record;
  throw new PilotError(409,"stale_publication","Open the approved private draft in this tab and check it before publishing. Nothing was sent.");
}

export function assertPreviewServed(req:Request, project:string, job:string, reference?:string, fresh?:PublicationWindow|null) {
  const {window,approvalDeadline}=servedReview(req,project,job,reference);
  if (!window || !approvalDeadline || (fresh!==undefined &&
      (fresh?.submitBy!==window.submitBy || fresh.expiresAt!==window.expiresAt))) {
    throw new PilotError(409,"stale_publication","We couldn’t confirm the deadline for this version. Refresh the app and ask your agency to check the review. No request was sent.");
  }
  const now=Date.now();
  if (now>window.submitBy || now>=approvalDeadline) {
    throw new PilotError(409,"stale_publication","The deadline to publish this version passed. Ask your agency for a new review. Your draft is saved. No request was sent.");
  }
}

function bind(session:string, user:CustomerRecord, project:string, job:string) {
  const config=listener();
  const app=ownedApp(user,project);
  if (user.mode!=="live" || app.simulated || app.userId!==user.id || !app.appId || app.id!==project ||
      (app.deployState!=="idle" && !(app.deployState==="published" && app.publishedUrl)) ||
      app.submissionState!=="confirmed" || app.operationToken || app.jobId!==job ||
      app.status?.status!=="completed" || app.status.app_id!==app.appId || app.status.job_id!==job) refuse();
  const creator=workspaceSession(user);
  const binding=creator.creatorBinding;
  const team=creator.provisioned?.team as {id?:number}|undefined;
  if (!creator.creatorKey || !binding || binding.externalId!==user.externalCreatorId || team?.id!==binding.teamId ||
      ![binding.id,binding.keyId,binding.teamId].every(n=>Number.isSafeInteger(n) && n>0)) refuse();
  // One stable host per app, even if the name changes. No operator-controlled
  // URL from the app or a browser is ever used as an upstream destination.
  const label=digest(JSON.stringify(["draft-v1",config.team,user.id,project,app.appId])).slice(0,32);
  const origin="https://d-"+label+"."+config.draftZone+(config.origin.port ? ":"+config.origin.port : "");
  const scope:Scope={session,user:user.id,project,app:app.appId,job,keyHash:digest(creator.creatorKey),
    binding:binding.id,team:binding.teamId,keyId:binding.keyId,origin,builder:config.origin.origin};
  // Bind every asset during an approved publication, including the handoff
  // HEAD. Expiration or replacement also invalidates the existing session.
  const review = getCustomerStore().publicationApproval(user.id,app);
  if (review) {
    scope.review = {previewVerificationId:Number(review.body.expected_preview_verification_id),sourceDigest:review.body.expected_source_digest};
    scope.approvalDeadline = review.deadline;
  }
  return {scope,key:creator.creatorKey};
}

function current(grant:Grant) {
  if (grant.expires<=Date.now()) refuse();
  const {session,project,job}=grant.scope;
  const user=draftSessionUser(session);
  if (!user || user.id!==grant.scope.user) refuse();
  const result=bind(session,user,project,job);
  if (JSON.stringify(result.scope)!==JSON.stringify(grant.scope)) refuse();
  return result.key;
}

function issue(table:Map<string,Grant>, grant:Grant) {
  for (const [hash,item] of table) if (item.expires<=Date.now()) table.delete(hash);
  if (table.size>=512) refuse();
  const token=nonce();
  table.set(digest(token),grant);
  return token;
}

export async function startPreview(req:Request,user:CustomerRecord,localId:string) {
  if (new URL(req.url).search) refuse();
  const input=await readJsonObject(req);
  if (typeof input.jobId!=="string" || !input.jobId || input.jobId.length>160) refuse();
  const session=draftSessionHash(req);
  const {scope}=bind(session,user,localId,input.jobId);
  const {origin}=scope;
  // Browsers fire iframe load even on a failed navigation. Check the
  // listener's record without reopening the app or consuming approval.
  if (input.step==="served" && Object.keys(input).length===3 && scope.review &&
      typeof input.reviewRef==="string" && /^[A-Za-z0-9_-]{43}$/.test(input.reviewRef)) {
    const {window,approvalDeadline}=servedReview(req,localId,input.jobId,input.reviewRef);
    const publication = window && approvalDeadline ? {
      submitBy:new Date(Math.min(approvalDeadline,window.submitBy)).toISOString(),
      checkedAt:new Date().toISOString(),
    } : null;
    return customerResponse({served:true,publication});
  }
  if (input.step==="begin" && Object.keys(input).length===2) {
    const challenge=issue(challenges,{scope,expires:Date.now()+45_000});
    return customerResponse({origin,challenge});
  }
  if (input.step!=="finish" || Object.keys(input).length!==3 || typeof input.challenge!=="string" ||
      !/^[a-zA-Z0-9_-]{43}$/.test(input.challenge)) refuse();
  const hash=digest(input.challenge);
  const saved=challenges.get(hash);
  if (!saved?.browser || saved.expires<=Date.now() || JSON.stringify(saved.scope)!==JSON.stringify(scope)) refuse();
  challenges.delete(hash);
  // The builder gets an opaque reference. It never travels to the app,
  // cannot open a draft and does not prove a human inspected the page.
  const reviewRef=scope.review ? nonce() : undefined;
  if (reviewRef) saved.reviewHash=digest(reviewRef);
  return customerResponse({origin,ticket:issue(tickets,saved),reviewRef});
}

function cookie(input:string,name:string) {
  const matches=input.split(";").map(part=>part.trim()).filter(part=>part.startsWith(name+"="));
  const value=matches[0]?.slice(name.length+1);
  return matches.length===1 && /^[A-Za-z0-9_-]{43}$/.test(value) ? digest(value) : undefined;
}
function set(name:string,value:string,ttl:number) {
  return name+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+ttl;
}

async function dispatch(req:Incoming) {
  // Only the dedicated listener passes requests here, after checking the
  // transport, host, browser Origin, method and size. No request is routed to
  // Next, and the listener discards errors and upstream response headers.
  if (req.method==="POST" && req.value) {
    const hash=digest(req.value);
    if (req.path==="/__draft/prepare") {
      const grant=challenges.get(hash);
      if (!grant || grant.browser || grant.scope.origin!==req.origin) return;
      current(grant);
      const token=nonce();
      grant.browser=digest(token);
      return {status:204,headers:{"Set-Cookie":set(preparation,token,45)}};
    }
    const grant=tickets.get(hash);
    if (req.path!=="/__draft/exchange" || !grant?.browser || grant.scope.origin!==req.origin ||
        cookie(req.cookie,preparation)!==grant.browser) return;
    tickets.delete(hash);
    // Refuse before exposing an iframe if Core cannot attest to this build.
    await file(grant,"/","HEAD");
    const prior=cookie(req.cookie,access);
    if (prior) sessions.delete(prior);
    const token=issue(sessions,{scope:grant.scope,expires:Date.now()+900_000,reviewHash:grant.reviewHash});
    return {status:204,headers:{"Set-Cookie":[set(preparation,"",0),set(access,token,900)]}};
  }
  const hash=cookie(req.cookie,access);
  if (!hash || !draftPath(req.path)) return;
  const grant=sessions.get(hash);
  if (!grant || grant.scope.origin!==req.origin) return;
  const response=await file(grant,req.path,req.method,hash);
  return response;
}
function file(grant:Grant,path:string,method:string,hash?:string) {
  const key=current(grant);
  const {app,job,builder}=grant.scope;
  return draftFile({appId:app,jobId:job,key,builder},path,method,
    ()=> (!hash || sessions.get(hash)===grant) && current(grant)===key,grant.scope.review,window=>{
      // Only the first completed root GET can establish a review. Asset
      // reads and iframe navigations cannot silently extend its deadline.
      if (hash && method==="GET" && grant.reviewHash && !grant.served) {
        grant.window=window;
        grant.served=true;
      }
    });
}
