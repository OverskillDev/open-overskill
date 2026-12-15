import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { reconcileWorkspaceApp } from "@/lib/customer-workspace";
import { PilotError, readJsonObject } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return workspaceRequest(req, "write", async user => {
    if (new URL(req.url).search || Object.keys(await readJsonObject(req)).length) {
      throw new PilotError(400,"invalid_input","Use the saved app to check its request.");
    }
    return customerResponse(await reconcileWorkspaceApp(req,user,(await ctx.params).id));
  });
}
