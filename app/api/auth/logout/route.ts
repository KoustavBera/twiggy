import {
  applyBufferedCookies,
  clearMatchingAuthCookies,
  createSupabaseRouteClient,
  isSameOriginRequest,
} from "../../../../backend/auth/cookies";
import { authJson } from "../../../../backend/auth/http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return authJson({ error: "Cross-origin request rejected" }, 403);
  }

  try {
    const { supabase, getPendingCookies, getPendingHeaders } =
      createSupabaseRouteClient(request);
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);

    const cleared = new Map(
      clearMatchingAuthCookies(request, (name) => name.startsWith("sb-")).map(
        (cookie) => [cookie.name, cookie],
      ),
    );
    for (const cookie of getPendingCookies()) {
      cleared.set(cookie.name, cookie);
    }

    return applyBufferedCookies(
      authJson({ signed_out: true }, 200),
      Array.from(cleared.values()),
      {
        "Cache-Control":
          "private, no-cache, no-store, must-revalidate, max-age=0",
        ...getPendingHeaders(),
      },
    );
  } catch {
    return applyBufferedCookies(
      authJson({ signed_out: true }, 200),
      clearMatchingAuthCookies(request, (name) => name.startsWith("sb-")),
      {
        "Cache-Control":
          "private, no-cache, no-store, must-revalidate, max-age=0",
      },
    );
  }
}
