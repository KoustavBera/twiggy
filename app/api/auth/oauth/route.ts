import { z } from "zod";
import {
  createSupabaseRouteClient,
  redirectNoStore,
  resolveAuthOrigin,
  sanitizeNextPath,
} from "../../../../backend/auth/cookies";
import { authJson } from "../../../../backend/auth/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const oauthProviderSchema = z.enum(["google", "github"]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const provider = oauthProviderSchema.safeParse(
    url.searchParams.get("provider"),
  );
  if (!provider.success) {
    return authJson({ error: "Unsupported OAuth provider" }, 400);
  }

  const origin = resolveAuthOrigin(request);
  const safeNext = sanitizeNextPath(url.searchParams.get("next"));
  const callbackUrl = new URL("/auth/callback", origin);
  if (safeNext !== "/") {
    callbackUrl.searchParams.set("next", safeNext);
  }

  try {
    const { supabase, applyCookies } = createSupabaseRouteClient(request);
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: provider.data,
      options: {
        redirectTo: callbackUrl.toString(),
        skipBrowserRedirect: true,
      },
    });
    if (error || !data?.url) {
      return redirectNoStore(`${origin}/?auth_error=oauth_unavailable`);
    }

    let authorizeUrl: URL;
    try {
      authorizeUrl = new URL(data.url);
    } catch {
      return redirectNoStore(`${origin}/?auth_error=oauth_unavailable`);
    }
    if (
      authorizeUrl.protocol !== "https:" &&
      authorizeUrl.protocol !== "http:"
    ) {
      return redirectNoStore(`${origin}/?auth_error=oauth_unavailable`);
    }

    return applyCookies(redirectNoStore(authorizeUrl.toString()));
  } catch {
    return redirectNoStore(`${origin}/?auth_error=oauth_unavailable`);
  }
}
