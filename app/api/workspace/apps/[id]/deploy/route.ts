import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { deployWorkspaceApp } from "@/lib/customer-workspace";
import { PilotError, readJsonObject } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return workspaceRequest(req, "write", async user => {
    const body = await readJsonObject(req);
    if (Object.keys(body).some(key=>key!=="expectedJobId" && key!=="reviewRef") ||
        (body.reviewRef!==undefined && (typeof body.reviewRef!=="string" || !/^[A-Za-z0-9_-]{43}$/.test(body.reviewRef))) ||
        typeof body.expectedJobId !== "string" ||
        !body.expectedJobId.trim() || body.expectedJobId.length > 160) {
      throw new PilotError(400, "invalid_publication", "Refresh the app and review its latest preview before publishing.");
    }
    return customerResponse({ app: await deployWorkspaceApp(req, user, (await ctx.params).id, body.expectedJobId, body.reviewRef) }, 202);
  });
}
