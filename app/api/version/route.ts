import { requireOwner, PRIVATE_HEADERS } from "@/lib/auth";
import { getBuildInfo } from "@/lib/version";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  return Response.json(getBuildInfo(), { headers: PRIVATE_HEADERS });
}
