import { randomInt } from "node:crypto";
import { detail, hostname, summary } from "./app-domain-records";
import type { DomainChange, DomainDetail, DomainSummary, DomainView, PreviousPublication } from "./app-domains-types";
import { requireCustomer } from "./customer-auth";
import { getCustomerStore, type CustomerApp, type CustomerRecord } from "./customer-store";
import { ownedApp, verifiedPublication, workspaceSession } from "./customer-workspace";
import { checkCreatorWrite } from "./operator";
import { appDomains, getDeploymentStatus } from "./overskill";
import { PilotError, type PilotSession } from "./pilot-security";

const unavailable = () => new PilotError(502, "domain_unavailable", "We couldn’t confirm the current domain settings. Refresh before making DNS changes.");
const changed = () => new PilotError(409, "workspace_changed", "The workspace changed during setup. Refresh to see the latest settings.");
const unconfirmed = () => new PilotError(409, "domain_unconfirmed", "We couldn’t confirm the last change. Refresh domains before retrying. If this persists, contact your administrator.");
const missing = () => new PilotError(404, "domain_not_found", "This domain is no longer listed for this app.");
const unpublished = () => new PilotError(409, "publication_required", "Open the latest published version of this app before managing its domains.");
const liveEnabled = () => process.env.OPEN_OVERSKILL_APP_DOMAINS === "1" && !!process.env.OPEN_OVERSKILL_PARENT_TEAM_ID;

function parseChange(input: Record<string, unknown>, simulated: boolean): DomainChange {
  const {action, domainId} = input;
  if (input.confirm === true) {
    if (action === "add" && Object.keys(input).length === 3) return {action, domain: hostname(input.domain, simulated)};
    if ((action === "check" || action === "primary" || action === "remove") && Object.keys(input).length === 4 &&
        typeof domainId === "number" && Number.isSafeInteger(domainId) && domainId > 0) {
      return {action, domainId, domain: hostname(input.domain, simulated)};
    }
  }
  throw new PilotError(400, "invalid_domain", "Confirm the exact domain and action before proceeding.");
}

function published(user: CustomerRecord, id: string) {
  const app = ownedApp(user, id);
  const demo = user.mode === "demo";
  if (app.simulated !== demo || !app.appId || !app.publishedUrl || (app.submissionState && app.submissionState !== "confirmed") ||
      (demo ? app.deployState !== "demo" : app.deployState !== "published" || !app.deploymentId)) throw unpublished();
  return app;
}

function revalidate(req: Request, user: CustomerRecord, app: CustomerApp, session: PilotSession) {
  if (requireCustomer(req).id !== user.id) throw changed();
  const current = published(user, app.id);
  const fresh = workspaceSession(user);
  if (fresh.creatorKey !== session.creatorKey || JSON.stringify(fresh.creatorBinding) !== JSON.stringify(session.creatorBinding) ||
      current.jobId !== app.jobId || current.appId !== app.appId || current.deploymentId !== app.deploymentId ||
      JSON.stringify(current.domainRequest) !== JSON.stringify(app.domainRequest)) throw changed();
  return current;
}

function checkChange(view: Pick<DomainView,"canAdd"|"domains">, change: DomainChange) {
  if (change.action === "add") {
    if (!view.canAdd) throw new PilotError(403, "domain_allowance", "This workspace has no available domain allowance. Credit packs don’t add domains.");
    if (view.domains.some(item => item.domain === change.domain)) throw new PilotError(409, "domain_exists", "This address is already connected.");
    return;
  }
  const selected = view.domains.find(item => item.id === change.domainId && item.domain === change.domain);
  if (!selected) throw missing();
  if (change.action === "primary" && (!selected.operational || selected.primary)) {
    throw new PilotError(409, "domain_not_ready", "Select a different address with verified DNS and active HTTPS.");
  }
}

function demoView(user: CustomerRecord, app: CustomerApp, selectedId?: number): DomainView {
  const rows = app.demoDomains || [];
  const selected = selectedId === undefined ? rows[0] : rows.find(item => item.id === selectedId);
  if (selectedId !== undefined && !selected) throw missing();
  const domains = rows.map(({id,domain,primary,dns,ssl,operational}) => ({id,domain,primary,dns,ssl,operational}));
  const canAdd = !getCustomerStore().listApps(user.id).some(item => item.demoDomains?.length);
  return {simulated:true, enabled:true, canAdd, domains, selected:selected || null};
}

function simulate(user: CustomerRecord, app: CustomerApp, change: DomainChange) {
  checkChange(demoView(user, app), change);
  let rows: DomainDetail[] = app.demoDomains || [];
  if (change.action === "add") {
    const apex = change.domain.split(".").length === 2;
    rows = [{id:randomInt(1, 2 ** 31), domain:change.domain, primary:false, dns:"pending", ssl:"pending", operational:false,
      apex, recordsComplete:true, records:(apex ? ["@", "www"] : [change.domain]).map(name => ({type:"CNAME",name,value:"routing.demo.test",ttl:300}))}];
  } else if (change.action === "remove") rows = rows.filter(row => row.id !== change.domainId);
  else if (change.action === "primary") rows = rows.map(row => ({...row, primary:row.id === change.domainId}));
  else rows = rows.map(row => row.id !== change.domainId ? row : {...row, dns:"verified", ssl:"active", operational:true});
  const next = {...app, demoDomains:rows};
  if (!getCustomerStore().compareAndSwapApp(user.id, app, next)) throw changed();
  return demoView(user, next);
}

async function liveList(app: CustomerApp, session: PilotSession) {
  const status = await getDeploymentStatus(session, app.appId, app.deploymentId);
  if (!status.ok || !verifiedPublication(app, status.json) ||
      (status.json.capabilities && status.json.capabilities.deployment_tracking !== "request-v1")) throw unpublished();
  return listDomains(app, session);
}

async function listDomains(app: CustomerApp, session: PilotSession) {
  const {ok,json} = await appDomains(session, app.appId, {action:"list"});
  if (!ok || !Array.isArray(json?.custom_domains) || typeof json.can_add_more !== "boolean" ||
      typeof json.cname_target !== "string") throw unavailable();
  const domains = json.custom_domains.map(summary);
  if (new Set(domains.map(row => row.id)).size !== domains.length ||
      new Set(domains.map(row => row.domain)).size !== domains.length ||
      domains.filter(row => row.primary).length > 1) throw unavailable();
  return {domains, canAdd:json.can_add_more, target:json.cname_target};
}

// The draft job identifies the screen the creator is looking at. Only the
// server can select the prior publication. No link is saved or used as proof
// for a new publish, and no queued request can be cleared by this read.
export async function readPreviousPublication(req: Request, user: CustomerRecord, id: string, jobId: string): Promise<PreviousPublication> {
  const app = ownedApp(user, id);
  // A stopped edit has no new preview. Its previous public receipt is
  // still worth checking, but only while this exact edit remains stopped.
  const outcome = app.status?.status;
  const stoppedEdit = !app.simulated && app.submissionState === "confirmed" &&
    (outcome === "failed" || outcome === "cancelled");
  if (requireCustomer(req).id !== user.id || !jobId || app.jobId !== jobId || app.status?.job_id !== jobId ||
      app.status.app_id !== app.appId || (app.status.app && app.status.app.id !== app.appId) ||
      (outcome !== "completed" && !stoppedEdit) || app.deployState !== "idle" ||
      app.operationToken || app.deploymentId || app.publishedUrl || app.simulated !== (user.mode === "demo") ||
      (app.submissionState && app.submissionState !== "confirmed")) throw changed();
  if (app.simulated) {
    if (!app.demoPublication?.jobId || app.demoPublication.jobId === jobId) throw unpublished();
    return {simulated:true, url:`/api/workspace/apps/${encodeURIComponent(id)}/preview?published=1`,
      domains:demoView(user, app).domains};
  }

  const deploymentId = app.previousDeploymentId;
  if (!app.appId || !deploymentId || !Number.isSafeInteger(deploymentId) || deploymentId < 1) throw unpublished();
  const session = workspaceSession(user);
  const stillCurrent = () => {
    if (requireCustomer(req).id !== user.id) throw changed();
    const current = ownedApp(user, id);
    const fresh = workspaceSession(user);
    if (fresh.creatorKey !== session.creatorKey || JSON.stringify(fresh.creatorBinding) !== JSON.stringify(session.creatorBinding) ||
        current.appId !== app.appId || current.jobId !== jobId || current.previousDeploymentId !== deploymentId ||
        current.deployState !== "idle" || current.operationToken || current.submissionState !== app.submissionState ||
        !current.status || current.status.status !== outcome || current.status.job_id !== jobId || current.status.app_id !== app.appId ||
        (current.status.app && current.status.app.id !== app.appId) ||
        current.deploymentId || current.publishedUrl || current.simulated !== app.simulated ||
        JSON.stringify(current.domainRequest) !== JSON.stringify(app.domainRequest)) throw changed();
  };
  const status = await getDeploymentStatus(session, app.appId, deploymentId).catch(() => null);
  stillCurrent();
  const url = status?.ok && status.json?.capabilities?.deployment_tracking === "request-v1"
    ? verifiedPublication({appId:app.appId, deploymentId}, status.json) : null;
  const hasKey = (value: string) => [session.creatorKey, process.env.OVERSKILL_PARTNER_API_KEY]
    .some(key => key && value.toLowerCase().includes(key.toLowerCase()));
  if (!url || hasKey(url)) throw new PilotError(409, "publication_unconfirmed",
    "We couldn’t confirm the previous release. Refresh the app before sharing a link.");
  const result: PreviousPublication = {simulated:false, url, domains:null};
  if (liveEnabled()) {
    // A prior timed-out domain change must be reconciled separately. Seeing
    // an older address here cannot settle the outstanding write.
    const list = app.domainRequest ? null : await listDomains(app, session).catch(() => null);
    stillCurrent();
    if (list && !hasKey(JSON.stringify(list.domains))) result.domains = list.domains;
    else result.domainsUnavailable = true;
  }
  return result;
}

// Record intent before a provider write. Only an explicit rejection or a
// matching subsequent list can release it. Never replay a timed-out POST.
function mark(app: CustomerApp, domainRequest?: DomainChange) {
  const next = {...app, domainRequest};
  if (!getCustomerStore().compareAndSwapApp(app.userId, app, next)) throw changed();
  return next;
}
function matches(change: DomainChange, domains: DomainSummary[]) {
  if (change.action === "add") return domains.some(row => row.domain === change.domain);
  if (change.action === "remove") return !domains.some(row => row.id === change.domainId || row.domain === change.domain);
  return domains.some(row => row.id === change.domainId && row.domain === change.domain && row.primary && row.operational);
}

export async function readDomains(req: Request, user: CustomerRecord, id: string, selectedId?: number): Promise<DomainView> {
  let app = published(user, id);
  if (user.mode === "demo") return demoView(user, app, selectedId);
  if (!liveEnabled()) return {simulated:false, enabled:false, canAdd:false, domains:[], selected:null};
  const session = workspaceSession(user);
  const {domains, canAdd, target} = await liveList(app, session);
  const selected = selectedId === undefined ? domains[0] : domains.find(row => row.id === selectedId);
  if (selectedId !== undefined && !selected) throw missing();
  let result: DomainDetail | null = null;
  if (selected) {
    const response = await appDomains(session, app.appId, {action:"detail",domainId:selected.id});
    if (!response.ok) throw unavailable();
    result = detail(response.json?.custom_domain, selected, target);
    if (selected.primary !== result.primary || selected.operational !== result.operational) throw unavailable();
  }
  const view = {simulated:false, enabled:true, canAdd, domains, selected:result};
  const bytes = JSON.stringify(view).toLowerCase();
  if ([session.creatorKey,process.env.OVERSKILL_PARTNER_API_KEY].some(key => key && bytes.includes(key.toLowerCase()))) throw unavailable();
  app = revalidate(req, user, app, session);
  if (app.domainRequest) {
    if (!matches(app.domainRequest, domains)) throw unconfirmed();
    mark(app);
  }
  return view;
}

export async function changeDomain(req: Request, user: CustomerRecord, id: string, input: Record<string,unknown>): Promise<DomainView> {
  getCustomerStore().assertPublishOpen();
  let app = published(user, id);
  const change = parseChange(input, user.mode === "demo");
  if (user.mode === "live" && !liveEnabled()) throw new PilotError(403,"domains_disabled","Domain setup is disabled for this builder.");
  if (app.domainRequest) throw unconfirmed();
  const db = getCustomerStore();
  const lock = db.claimOperation(user.id, "app-write");
  if (!lock) throw changed();
  try {
    const session = workspaceSession(user);
    const list = user.mode === "live" ? await liveList(app, session) : null;
    await checkCreatorWrite(req, user);
    app = revalidate(req, user, app, session);
    if (!list) return simulate(user, app, change);
    checkChange(list, change);
    if (change.action !== "check") app = mark(app, change);
    const response = await appDomains(session, app.appId, change).catch(() => { throw change.action === "check" ? unavailable() : unconfirmed(); });
    if (!response.ok) {
      if ([400,403,422].includes(response.status)) {
        if (app.domainRequest) mark(revalidate(req, user, app, session));
        throw new PilotError(422,"domain_rejected","The domain change was declined. Check the address, permissions and available domains.");
      }
      throw change.action === "check" ? unavailable() : unconfirmed();
    }
    const data = response.json;
    let selectedId: number | undefined;
    if (change.action === "remove") {
      if (data?.success !== true) throw unconfirmed();
    } else {
      const returned = summary(data?.custom_domain);
      if (returned.domain !== change.domain || (change.action !== "add" && returned.id !== change.domainId) ||
          (change.action === "add" && response.status !== 201) ||
          (change.action === "primary" && !returned.primary)) throw unconfirmed();
      if (change.action === "check" && (!data.cloudflare_status || !data.ssl_status ||
          (returned.operational && (data.cloudflare_status !== "active" || data.ssl_status !== "active")))) throw unavailable();
      selectedId = returned.id;
    }
    revalidate(req, user, app, session);
    return await readDomains(req, user, id, selectedId);
  } finally {
    db.releaseOperation(user.id, "app-write", lock);
  }
}
