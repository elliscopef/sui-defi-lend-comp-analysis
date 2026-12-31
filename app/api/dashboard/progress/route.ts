import { requireOwner, PRIVATE_HEADERS } from "@/lib/auth";
import { getRefreshProgress } from "@/lib/refresh-progress";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  return Response.json(getRefreshProgress(), { headers: PRIVATE_HEADERS });
}
