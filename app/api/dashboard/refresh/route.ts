import { requireOwner, PRIVATE_HEADERS } from "@/lib/auth";
import { getDashboard } from "@/lib/dashboard-store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = await requireOwner(request);
  if (denied) return denied;

  try {
    const { payload, cooldown, cooldownRemainingMs } = await getDashboard({
      refresh: true,
      trigger: "manual",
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

export async function GET(request: Request) {
  return POST(request);
}
