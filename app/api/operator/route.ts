import { customerResponse, customerError } from "@/lib/customer-auth";
import { operatorRequest } from "@/lib/operator";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(req: Request) {
  try { return customerResponse(await operatorRequest(req)); }
  catch (error) { return customerError(error); }
}
export const POST = GET;
