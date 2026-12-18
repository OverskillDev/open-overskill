import { customerResponse, requireCustomer, workspaceRequest } from "@/lib/customer-auth";
import { workspaceHome, workspaceLibrary, workspaceSummary } from "@/lib/customer-workspace";
import { getCustomerStore } from "@/lib/customer-store";
import { creatorBuilderAccess } from "@/lib/operator";
import { creatorCredentialExpiry } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(req: Request) {
  return workspaceRequest(req, "read", async user => {
    // A foreground refresh needs only the current user's local counters.
    // Avoid loading drafts, calling the billing service or checking a caller-supplied ID.
    const view = new URL(req.url).searchParams.get("view");
    // workspaceRequest checks the live cookie, invitation and expected customer.
    // Idle tabs need no customer details, creator credentials or Core reads.
    if (view === "session") return customerResponse({ active: true });
    if (view === "limits") {
      return customerResponse({ limits: getCustomerStore().workspaceLimits(user.id) });
    }
    if (view === "activity") {
      return customerResponse({ activity: getCustomerStore().workspaceActivity(user.id) });
    }
    const builderAccess = await creatorBuilderAccess(user);
    if (view === "access") {
      const db = getCustomerStore();
      const expired = user.mode === "live" && creatorCredentialExpiry(db.getCreator(user.id).provisioned).expired;
      return customerResponse({ builderAccess, limits: db.workspaceLimits(user.id),
        ...(expired && { credentialExpired: true }) });
    }
    const templates = await workspaceLibrary(req, user, builderAccess);
    // A library refresh does not need to load the client's app history.
    const home = view === "templates" ? workspaceSummary(requireCustomer(req)) : workspaceHome(requireCustomer(req), req);
    // Keep the private fields for explicit resume or review. A withdrawn template
    // exposes only the revision needed to discard the saved quiz.
    const db = getCustomerStore();
    const canUseLibrary = builderAccess === "active" && home.provisioned && !home.administratorOnly &&
      !home.limits.paused && !home.credential?.expired;
    const trackers = canUseLibrary && user.mode === "demo" ? db.visibleTrackers(user.id) : [];
    const saved = canUseLibrary ? db.quizDraft(user.id) : null;
    const shared = saved && templates.find(t => t.id === saved.campaign.id);
    const current = saved && shared?.version === saved.campaign.version ? shared : undefined;
    const update = saved && shared && shared.version > saved.campaign.version && !db.restoredPilot
      ? { title: shared.title, version: shared.version } : undefined;
    const library = { templates, builderAccess, ...(trackers.length > 0 && { trackers }),
      ...(saved && { quizDraft: { revision: saved.revision, title: current?.title, update,
        ...((current || update) && { templateId: saved.campaign.id }),
        ...(current && saved.campaign.destination === "" && { needsDestination: true }) } }) };
    if (view === "templates") return customerResponse({ ...library, limits: home.limits,
      ...(home.credential?.expired && { credentialExpired: true }) });
    return customerResponse({ ...home, ...library,
      ...(home.credential?.expiresAt && { checkedAt: Date.now() }) });
  });
}
