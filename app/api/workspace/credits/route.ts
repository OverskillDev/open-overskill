import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { workspaceCredits } from "@/lib/customer-workspace";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(req: Request) {
  return workspaceRequest(req, "read", async user => {
    return customerResponse(await workspaceCredits(user));
  });
}
