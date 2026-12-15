import { customerMode, customerOrigin } from "@/lib/customer-configuration";
import { isLoopback } from "@/lib/pilot-security";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

// A local agent can check which demo it is talking to before opening Admin.
// Never create a session, read an account, or expose environment values here.
export async function GET(request: Request) {
  const unavailable = () => new Response(null, { status: 404, headers });
  try {
    const origin = customerOrigin();
    if (customerMode() !== "demo" || process.env.OPEN_OVERSKILL_HOSTED === "1" ||
        process.env.OVERSKILL_LIVE_ENABLED === "1" || !isLoopback(origin.hostname) ||
        request.headers.get("host") !== origin.host ||
        (request.headers.has("origin") && request.headers.get("origin") !== origin.origin)) return unavailable();
    return Response.json({
      version: 1, mode: "demo", liveActions: false,
      pages: { example: "/?example=agency#agency", admin: "/admin?example=agency&walkthrough=quiz",
        workspace: "/workspace", help: "/help" },
      docs: { index: "/llms.txt", api: "/openapi.json" },
      steps: ["preview_brand", "save_in_demo", "import_quiz", "verify_client_isolation"],
    }, { headers });
  } catch { return unavailable(); }
}
