import { customerResponse, workspaceRequest } from "@/lib/customer-auth";
import { readCurrentPublication, readWorkspaceApp } from "@/lib/customer-workspace";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Open in a new tab using the customer's current session. Only the verified
// receipt supplies the destination. Never accept a destination from the form.
const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
function unavailable(status: number) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Check the app link</title>
<style>body{margin:12vh auto;padding:0 24px;max-width:30rem;font:1rem/1.6 system-ui;color:#1b2430}h1{font-size:1.5rem;line-height:1.25}</style></head>
<body><main><h1>We couldn’t confirm this public link</h1>
<p>Close this tab and reopen the saved app in your workspace. Sign in again if prompted.</p>
<p>Wait for a confirmed link before sharing. You don’t need to publish again.</p></main></body></html>`, {
    status, headers: { ...noStore, "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" },
  });
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const query = new URL(req.url).searchParams;
  if (query.get("view") === "open") {
    const release = query.get("release");
    if (!release || !/^[a-f0-9]{64}$/.test(release) || Array.from(query).length !== 2) return unavailable(400);
    const response = await workspaceRequest(req, "read", async user => {
      const { url } = await readCurrentPublication(user, (await ctx.params).id, release);
      return new Response(null, { status: 303, headers: { ...noStore, Location: url } });
    });
    return response.status === 303 ? response : unavailable(response.status);
  }
  return workspaceRequest(req, "read", async user => {
    const { id } = await ctx.params;
    if (query.get("view") === "publication") {
      return customerResponse(await readCurrentPublication(user, id, query.get("release") ?? undefined));
    }
    return customerResponse({ app: await readWorkspaceApp(user, id) });
  });
}
