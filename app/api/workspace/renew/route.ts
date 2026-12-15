import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { renewWorkspace } from "@/lib/customer-workspace";
import { readJsonObject } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(req:Request) {
  return workspaceRequest(req, "write", async user => {
    const body = await readJsonObject(req,256);
    return customerResponse(await renewWorkspace(req,user,body));
  });
}
