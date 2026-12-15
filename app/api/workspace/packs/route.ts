import { customerResponse, requireCustomer, workspaceRequest } from "@/lib/customer-auth";
import { workspacePacks } from "@/lib/customer-workspace";
import { creatorBuilderAccess } from "@/lib/operator";
import { getCustomerStore } from "@/lib/customer-store";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(req: Request) {
  return workspaceRequest(req, "read", async user => {
    const builderAccess = await creatorBuilderAccess(user);
    if (builderAccess !== "active" || getCustomerStore().workspaceLimits(requireCustomer(req).id).paused) {
      return customerResponse({ packs: [], checkoutAvailable: false, simulated: user.mode === "demo", builderAccess,
        message: "Purchases are on hold. You can still review earlier receipts." });
    }
    return customerResponse({ ...await workspacePacks(user), builderAccess });
  });
}
