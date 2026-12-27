import { z } from "zod";
import { extractOAuthAvatarUrl } from "../contracts/avatar";
import {
  createSupabaseRouteClient,
  hasSupabaseAuthCookie,
  isSameOriginRequest,
} from "./cookies";
import { supabaseAuth } from "./supabase";

const expiryClaim = z.object({ exp: z.number().int().nonnegative() });

export type VerifiedIdentity = {
  userId: string;
  email: string | null;
  avatarUrl: string | null;
  token: string;
  authMethod: "bearer" | "cookie";
  applyCookies: <T extends Response>(response: T) => T;
};

export type RequestIdentityResult =
  | { ok: true; identity: VerifiedIdentity }
  | {
      ok: false;
      status: 401 | 403;
      error: string;
      applyCookies?: <T extends Response>(response: T) => T;
    };

const identityPassthrough = <T extends Response>(response: T): T => response;

export async function verifyBearer(request: Request) {
  const header = request.headers.get("Authorization") ?? "";
  if (header.length > 8192) return null;
  const match = /^Bearer ([\w-]+\.([\w-]+)\.[\w-]+)$/i.exec(header);
  if (!match) return null;
  const [, token, payload] = match;

  // Unverified claims can only reject a request. Supabase must verify the
  // token and return the user before that user can reach the MCP server.
  try {
    const claims = expiryClaim.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    if (!claims.success || claims.data.exp <= Math.floor(Date.now() / 1000))
      return null;
  } catch {
    return null;
  }

  const { data, error } = await supabaseAuth().getUser(token);
  if (error && (!error.status || error.status === 429 || error.status >= 500)) {
    throw new Error("Auth verification unavailable");
  }
  if (error || !data.user) return null;
  return {
    token,
    userId: data.user.id,
    email: data.user.email ?? null,
    avatarUrl: extractOAuthAvatarUrl(data.user.user_metadata),
  };
}

export async function verifyRequestIdentity(
  request: Request,
): Promise<RequestIdentityResult> {
  // Never fall back to ambient cookies when an Authorization header was sent.
  if (request.headers.has("authorization")) {
    const principal = await verifyBearer(request);
    if (!principal) {
      return { ok: false, status: 401, error: "Unauthorized" };
    }
    return {
      ok: true,
      identity: {
        ...principal,
        authMethod: "bearer",
        applyCookies: identityPassthrough,
      },
    };
  }

  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && !isSameOriginRequest(request)) {
    return {
      ok: false,
      status: 403,
      error: "Cross-origin request rejected",
    };
  }

  if (!hasSupabaseAuthCookie(request)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  const { data, error } = await supabase.auth.getUser();
  if (error && (!error.status || error.status === 429 || error.status >= 500)) {
    throw new Error("Auth verification unavailable");
  }
  if (error || !data.user) {
    return { ok: false, status: 401, error: "Unauthorized", applyCookies };
  }

  // getSession() is only read after getUser() succeeded to obtain the
  // server-side access token for forwarding to /mcp.
  const { data: sessionData, error: sessionError } =
    await supabase.auth.getSession();
  if (sessionError || !sessionData.session?.access_token) {
    return { ok: false, status: 401, error: "Unauthorized", applyCookies };
  }

  return {
    ok: true,
    identity: {
      userId: data.user.id,
      email: data.user.email ?? null,
      avatarUrl: extractOAuthAvatarUrl(data.user.user_metadata),
      token: sessionData.session.access_token,
      authMethod: "cookie",
      applyCookies,
    },
  };
}
