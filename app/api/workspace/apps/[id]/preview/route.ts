import { customerMode, workspaceRequest } from "@/lib/customer-auth";
import { demoPreview } from "@/lib/customer-workspace";
import { PilotError } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function previewPage(body: string, status = 200) {
  return new Response(body, { status, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
  } });
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const response = await workspaceRequest(req, "read", async user => {
    const query = new URL(req.url).searchParams;
    const published = query.get("published") === "1";
    if (query.size && (query.size !== 1 || (!published && !query.get("revision")))) {
      throw new PilotError(400, "invalid_preview", "Choose either the draft or the published demo.");
    }
    return previewPage(demoPreview(user, (await ctx.params).id, published));
  });

  // WebKit can refuse a refresh of the sandboxed sample tab. Keep the refusal
  // and present static guidance only for a local published demo navigation.
  if (response.status !== 403 || req.method !== "GET" || new URL(req.url).search !== "?published=1" ||
      req.headers.get("sec-fetch-dest") !== "document" || !req.headers.get("accept")?.includes("text/html") ||
      customerMode() !== "demo" || process.env.OPEN_OVERSKILL_HOSTED === "1" || process.env.OVERSKILL_LIVE_ENABLED === "1" ||
      (await response.clone().json()).code !== "cross_origin_request") return response;

  return previewPage(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Reopen the demo from your workspace</title>
<style>:root{color-scheme:light dark}body{max-width:32rem;margin:12vh auto;padding:0 1.5rem;font:1rem/1.6 system-ui}
h1{font-size:1.6rem;line-height:1.2;text-wrap:balance}</style></head>
<body><main><h1>Reopen the demo from your workspace</h1>
<p>Close this preview tab. In your workspace, open the saved app under <strong>Your apps</strong> and choose <strong>Open demo</strong>.</p>
<p>If you have unpublished changes, choose <strong>Previous demo</strong> to see the last published version.</p>
<p>You don’t need to publish again.</p></main></body></html>`, response.status);
}

export async function POST(req:Request,ctx:{params:Promise<{id:string}>}) {
  return workspaceRequest(req,"write",async user=>{
    if (!process.env.OPEN_OVERSKILL_DRAFT_ZONE) throw new PilotError(404,"draft_disabled","Private preview is unavailable.");
    const {startPreview}=await import("@/lib/agency-preview");
    return startPreview(req,user,(await ctx.params).id);
  });
}
