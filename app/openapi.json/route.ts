import spec from "@/openapi.json";
export const dynamic = "force-static";
export function GET() { return Response.json(spec); }
