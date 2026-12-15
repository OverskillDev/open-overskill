import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { provisionWorkspace } from "@/lib/customer-workspace";
import { readJsonObject } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(req: Request) {
  return workspaceRequest(req, "write", async user => {
    await readJsonObject(req);
    return customerResponse(await provisionWorkspace(req, user));
  });
}
