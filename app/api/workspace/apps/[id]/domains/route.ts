import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { changeDomain, readDomains, readPreviousPublication } from "@/lib/app-domains";
import { PilotError, readJsonObject } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Context) {
  return workspaceRequest(req, "read", async user => {
    const query = new URL(req.url).searchParams;
    const draft = query.get("previousFor");
    if (query.size === 1 && draft && draft.length <= 160) {
      return customerResponse(await readPreviousPublication(req, user, (await ctx.params).id, draft));
    }
    const value = query.get("domainId");
    if (query.size && (query.size !== 1 || !value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))) {
      throw new PilotError(400, "invalid_domain", "Select a saved domain.");
    }
    return customerResponse(await readDomains(req, user, (await ctx.params).id, value ? Number(value) : undefined));
  });
}

export async function POST(req: Request, ctx: Context) {
  return workspaceRequest(req, "write", async user => {
    if (new URL(req.url).search) throw new PilotError(400, "invalid_domain", "Unexpected domain parameters.");
    return customerResponse(await changeDomain(req, user, (await ctx.params).id, await readJsonObject(req, 1500)));
  });
}
