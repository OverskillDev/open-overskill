import { customerError, customerResponse, requireCustomer } from "@/lib/customer-auth";
import { renewWorkspace } from "@/lib/customer-workspace";
import { readJsonObject } from "@/lib/pilot-security";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(req:Request) {
  try {
    const body = await readJsonObject(req,256);
    const user = requireCustomer(req,{mutation:true});
    return customerResponse(await renewWorkspace(req,user,body));
  } catch (error) { return customerError(error); }
}
