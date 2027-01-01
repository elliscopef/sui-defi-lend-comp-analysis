import { requireOwner, PRIVATE_HEADERS } from "@/lib/auth";
import { getRefreshProgress } from "@/lib/refresh-progress";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  return Response.json(
    { ...getRefreshProgress(), source_mode: process.env.HTTP_REPLAY_DIR?.trim() ? "replay" : "live" },
    { headers: PRIVATE_HEADERS },
  );
}
