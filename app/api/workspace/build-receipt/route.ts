import { customerError, customerResponse, requireCustomer } from "@/lib/customer-auth";
import { getCustomerStore } from "@/lib/customer-store";
import { publicWorkspaceApp, validBuildRequestId } from "@/lib/customer-workspace";
import { PilotError } from "@/lib/pilot-security";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Reads the local submission only. A missing receipt is not a refusal and
// must never start a job, poll a different job or adopt another user's app.
export async function GET(req: Request) {
  try {
    const user = requireCustomer(req);
    const params = new URL(req.url).searchParams;
    const requestId = params.get("requestId");
    if (params.size !== 1 || !validBuildRequestId(requestId)) {
      throw new PilotError(400, "invalid_request_id", "Choose one build reference.");
    }
    const db = getCustomerStore();
    const app = db.appForBuildRequest(user.id, requestId);
    if (!app) {
      const appId = db.declinedBuild(user.id,requestId);
      if (appId !== undefined) return customerResponse({requestId, state:"rejected", appId});
    }
    if (!app) throw new PilotError(404, "receipt_unavailable", "This workspace has no current app for that build reference.");
    return customerResponse({ requestId, app: publicWorkspaceApp(app), limits: db.workspaceLimits(user.id) });
  } catch (error) { return customerError(error); }
}
