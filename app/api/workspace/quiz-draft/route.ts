import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { workspaceQuizDraft } from "@/lib/customer-workspace";
import { readJsonObject } from "@/lib/pilot-security";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request) {
  return workspaceRequest(req, "write", async user =>
    customerResponse(await workspaceQuizDraft(req, user, await readJsonObject(req))));
}
