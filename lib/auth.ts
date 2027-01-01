import { requireIdentity } from "../cursor/identity";

export function hostedIdentityRequired(): boolean {
  return Boolean(
    process.env.CURSOR_APP_ID?.trim() || process.env.VERCEL?.trim() || process.env.VERCEL_ENV?.trim(),
  );
}

export async function requireOwner(request: Request): Promise<Response | null> {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  if (hostedIdentityRequired() && identity.simulated) {
    return Response.json(
      { error: "unauthorized", reason: "missing_header" },
      { status: 401, headers: PRIVATE_HEADERS },
    );
  }
  return null;
}

export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
};
