import { workspaceRequest } from "@/lib/customer-auth";
import { demoPreview } from "@/lib/customer-workspace";
import { PilotError } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return workspaceRequest(req, "read", async user => {
    const query = new URL(req.url).searchParams;
    const published = query.get("published") === "1";
    if (query.size && (query.size !== 1 || (!published && !query.get("revision")))) {
      throw new PilotError(400, "invalid_preview", "Choose either the draft or the published demo.");
    }
    const body = demoPreview(user, (await ctx.params).id, published);
    return new Response(body, { headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox",
      "Referrer-Policy": "no-referrer",
    } });
  });
}

export async function POST(req:Request,ctx:{params:Promise<{id:string}>}) {
  return workspaceRequest(req,"write",async user=>{
    if (!process.env.OPEN_OVERSKILL_DRAFT_ZONE) throw new PilotError(404,"draft_disabled","Private preview is unavailable.");
    const {startPreview}=await import("@/lib/agency-preview");
    return startPreview(req,user,(await ctx.params).id);
  });
}
