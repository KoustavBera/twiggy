import { NextResponse, type NextRequest } from "next/server";
import {
  createSupabaseProxyClient,
  hasSupabaseAuthCookie,
} from "./backend/auth/cookies";

export async function proxy(request: NextRequest) {
  if (!hasSupabaseAuthCookie(request)) {
    return NextResponse.next({ request });
  }
  try {
    const { supabase, getResponse } = createSupabaseProxyClient(request);
    await supabase.auth.getUser();
    return getResponse();
  } catch {
    // Route handlers remain authoritative for authentication.
    return NextResponse.next({ request });
  }
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|mcp(?:/|$)|api/health(?:/|$)|api/eval/token(?:/|$)|api/internal(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff|woff2)$).*)",
  ],
};
