import { requireOwner, PRIVATE_HEADERS } from "@/lib/auth";
import { getDashboard } from "@/lib/dashboard-store";

export const dynamic = "force-dynamic";
export const revalidate = 300;

export async function GET(request: Request) {
  const denied = await requireOwner(request);
  if (denied) return denied;

  const url = new URL(request.url);
  const refresh = url.searchParams.get("refresh") === "1";
  try {
    const { payload, cooldown, cooldownRemainingMs } = await getDashboard({
      refresh,
      trigger: refresh ? "manual" : "initial",
    });
    return Response.json(
      {
        ...payload,
        cooldown,
        cooldownRemainingMs,
      },
      {
        status: cooldown ? 429 : 200,
        headers: PRIVATE_HEADERS,
      },
    );
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Dashboard unavailable" },
      { status: 503, headers: PRIVATE_HEADERS },
    );
  }
}
