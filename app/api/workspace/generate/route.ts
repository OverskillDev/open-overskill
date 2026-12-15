import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { generateWorkspaceApp } from "@/lib/customer-workspace";
import { getCustomerStore } from "@/lib/customer-store";
import { readJsonObject } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(req: Request) {
  return workspaceRequest(req, "write", async user => {
    const input = await readJsonObject(req);
    const app = await generateWorkspaceApp(req, user, input);
    return customerResponse({ requestId: input.requestId, app, limits: getCustomerStore().workspaceLimits(user.id) }, 202);
  });
}
