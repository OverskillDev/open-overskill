import { customerResponse, requireCustomer, workspaceRequest } from "@/lib/customer-auth";
import { createWorkspacePurchase, readWorkspacePurchase, workspacePurchaseHistory } from "@/lib/customer-purchases";
import { getCustomerStore } from "@/lib/customer-store";
import { PilotError, readJsonObject } from "@/lib/pilot-security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return workspaceRequest(req, "read", async user => {
    if (new URL(req.url).searchParams.has("view")) return customerResponse(await workspacePurchaseHistory(req, user));
    const purchase = await readWorkspacePurchase(user);
    // Read after the payment check. A recovered receipt can reopen an unspent
    // build allowance, and a reversal can close it on this same refresh.
    const db = getCustomerStore();
    return customerResponse({ purchase, ...(db.supervised ? { supervised: db.workspaceLimits(user.id).supervised } : {}) });
  });
}
export async function POST(req: Request) {
  return workspaceRequest(req, "write", async () => {
    const { previousPurchaseId, ...input } = await readJsonObject(req, 2000);
    const user = requireCustomer(req, {mutation:true});
    // Compare only against this customer's journal. Never look up a receipt
    // by a browser-supplied ID. The purchase service rechecks after preflight.
    if (previousPurchaseId !== (getCustomerStore().latestPurchase(user.id)?.id ?? null)) {
      throw new PilotError(409, "purchase_changed", "Your purchase history changed. No new checkout was started.");
    }
    if (!Object.hasOwn(input,"priceCents") || !Object.hasOwn(input,"credits")) {
      throw new PilotError(400, "quote_required", "Refresh the packs and review the price and credits before buying.");
    }
    return customerResponse({ purchase: await createWorkspacePurchase(req, user, input) });
  });
}
