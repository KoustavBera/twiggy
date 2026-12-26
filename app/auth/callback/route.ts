import {
  applyBufferedCookies,
  clearMatchingAuthCookies,
  createSupabaseRouteClient,
  redirectNoStore,
  resolveAuthOrigin,
  sanitizeNextPath,
} from "../../../backend/auth/cookies";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isCodeVerifierCookie = (name: string) => name.includes("-code-verifier");

export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = resolveAuthOrigin(request);
  const safeNext = sanitizeNextPath(url.searchParams.get("next"));
  const code = url.searchParams.get("code");
  const upstreamError = url.searchParams.get("error");

  const failRedirect = () =>
    applyBufferedCookies(
      redirectNoStore(`${origin}/?auth_error=oauth_failed`),
      clearMatchingAuthCookies(request, isCodeVerifierCookie),
      {
        "Cache-Control":
          "private, no-cache, no-store, must-revalidate, max-age=0",
      },
    );

  if (upstreamError || !code || code.length > 2048) {
    return failRedirect();
  }

  try {
    const { supabase, applyCookies } = createSupabaseRouteClient(request);
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error || !data.session) {
      return failRedirect();
    }
    return applyCookies(redirectNoStore(new URL(safeNext, origin).toString()));
  } catch {
    return failRedirect();
  }
}
