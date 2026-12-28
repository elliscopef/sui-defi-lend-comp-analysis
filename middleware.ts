import { NextResponse } from "next/server";
import { getIdentity } from "./cursor/identity";

export async function middleware(request: Request) {
  const url = new URL(request.url);
  if (url.pathname === "/robots.txt") {
    const res = NextResponse.next();
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  }

  const identity = await getIdentity(request);
  if (!identity.verified) {
    if (url.pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "unauthorized", reason: identity.reason },
        {
          status: 401,
          headers: {
            "Cache-Control": "private, no-store",
            "X-Robots-Tag": "noindex, nofollow",
          },
        },
      );
    }
    return new NextResponse("Unauthorized", {
      status: 401,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  }

  const res = NextResponse.next();
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
