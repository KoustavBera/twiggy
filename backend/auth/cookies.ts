import {
  createServerClient,
  parseCookieHeader,
  serializeCookieHeader,
  type CookieOptions,
} from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { parseSupabasePublicEnv } from "../config/env";

export const DEFAULT_SESSION_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

type BufferedCookie = {
  name: string;
  value: string;
  options: CookieOptions;
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isSecureCookieContext(request?: Request): boolean {
  if (process.env.NODE_ENV !== "production") return false;
  if (!request) return true;
  try {
    const url = new URL(request.url);
    if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

export function sessionCookieOptions(secure: boolean): CookieOptions {
  return {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure,
    maxAge: DEFAULT_SESSION_MAX_AGE_SECONDS,
  };
}

function enforceCookieSecurity(
  options: CookieOptions | undefined,
  secure: boolean,
): CookieOptions {
  return {
    ...options,
    path: options?.path ?? "/",
    sameSite: "lax",
    httpOnly: true,
    secure,
  };
}

export function parseRequestCookies(
  request: Request,
): Array<{ name: string; value: string }> {
  return parseCookieHeader(request.headers.get("cookie") ?? "").map(
    (cookie) => ({
      name: cookie.name,
      value: cookie.value ?? "",
    }),
  );
}

export function hasSupabaseAuthCookie(request: Request): boolean {
  return parseRequestCookies(request).some(({ name }) =>
    name.startsWith("sb-"),
  );
}

export function applyBufferedCookies<T extends Response>(
  response: T,
  cookies: BufferedCookie[],
  headers: Record<string, string>,
): T {
  if (cookies.length === 0 && Object.keys(headers).length === 0) {
    return response;
  }
  const nextHeaders = new Headers(response.headers);
  for (const { name, value, options } of cookies) {
    nextHeaders.append(
      "Set-Cookie",
      serializeCookieHeader(name, value, options),
    );
  }
  for (const [key, value] of Object.entries(headers)) {
    nextHeaders.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  }) as T;
}

export function createSupabaseRouteClient(request: Request) {
  const env = parseSupabasePublicEnv(process.env);
  const secure = isSecureCookieContext(request);
  const incoming = new Map(
    parseRequestCookies(request).map((cookie) => [cookie.name, cookie.value]),
  );
  const pending = new Map<string, BufferedCookie>();
  const pendingHeaders: Record<string, string> = {};

  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookieOptions: sessionCookieOptions(secure),
      cookies: {
        getAll() {
          const merged = new Map(incoming);
          for (const [name, cookie] of pending) {
            if (cookie.value === "" && cookie.options.maxAge === 0) {
              merged.delete(name);
            } else {
              merged.set(name, cookie.value);
            }
          }
          return Array.from(merged, ([name, value]) => ({ name, value }));
        },
        setAll(cookiesToSet, headers) {
          for (const cookie of cookiesToSet) {
            pending.set(cookie.name, {
              name: cookie.name,
              value: cookie.value,
              options: enforceCookieSecurity(cookie.options, secure),
            });
          }
          Object.assign(pendingHeaders, headers);
        },
      },
    },
  );

  return {
    supabase,
    applyCookies<T extends Response>(response: T): T {
      return applyBufferedCookies(
        response,
        Array.from(pending.values()),
        pendingHeaders,
      );
    },
    getPendingCookies(): BufferedCookie[] {
      return Array.from(pending.values());
    },
    getPendingHeaders(): Record<string, string> {
      return { ...pendingHeaders };
    },
  };
}

export function createSupabaseProxyClient(request: NextRequest) {
  const env = parseSupabasePublicEnv(process.env);
  const secure = isSecureCookieContext(request);
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookieOptions: sessionCookieOptions(secure),
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(
              name,
              value,
              enforceCookieSecurity(options, secure),
            );
          }
          for (const [key, value] of Object.entries(headers)) {
            response.headers.set(key, value);
          }
        },
      },
    },
  );

  return {
    supabase,
    getResponse: () => response,
  };
}

function parseOrigin(raw: string | null | undefined): string | null {
  if (!raw || raw === "null") return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isSameOriginRequest(request: Request): boolean {
  const allowed = new Set<string>();
  let requestProtocol: string | null = null;
  try {
    const reqUrl = new URL(request.url);
    if (reqUrl.protocol === "http:" || reqUrl.protocol === "https:") {
      allowed.add(reqUrl.origin);
      requestProtocol = reqUrl.protocol;
    }
  } catch {
    // Ignore malformed request URL.
  }
  const appOrigin = parseOrigin(process.env.APP_URL);
  if (appOrigin) allowed.add(appOrigin);

  // Next.js servers and reverse proxies may rewrite request.url hostname
  // (e.g. localhost vs 127.0.0.1 or preview domains). Also allow the matching
  // request Host header with the request protocol.
  const hostHeader = request.headers.get("host")?.trim();
  if (hostHeader) {
    const forwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    const proto =
      forwardedProto === "https" || forwardedProto === "http"
        ? `${forwardedProto}:`
        : requestProtocol;
    if (proto) {
      const hostOrigin = parseOrigin(`${proto}//${hostHeader}`);
      if (hostOrigin) allowed.add(hostOrigin);
    }
  }

  if (allowed.size === 0) return false;

  const originHeader = request.headers.get("origin");
  if (originHeader !== null) {
    const parsedOrigin = parseOrigin(originHeader);
    return parsedOrigin !== null && allowed.has(parsedOrigin);
  }

  const refererOrigin = parseOrigin(request.headers.get("referer"));
  return refererOrigin !== null && allowed.has(refererOrigin);
}

export function resolveAuthOrigin(request: Request): string {
  try {
    const reqUrl = new URL(request.url);
    const hostHeader = request.headers.get("host")?.trim();
    if (hostHeader) {
      const hostOrigin = parseOrigin(`${reqUrl.protocol}//${hostHeader}`);
      if (hostOrigin && LOOPBACK_HOSTS.has(new URL(hostOrigin).hostname)) {
        return hostOrigin;
      }
    }
    if (LOOPBACK_HOSTS.has(reqUrl.hostname)) {
      return reqUrl.origin;
    }
  } catch {
    // Fall through to APP_URL.
  }
  const appOrigin = parseOrigin(process.env.APP_URL);
  if (appOrigin) return appOrigin;
  return new URL(request.url).origin;
}

export function redirectNoStore(location: string, status = 302): Response {
  const headers = new Headers({
    Location: location,
    "Cache-Control": "no-store",
  });
  return new Response(null, { status, headers });
}

export function clearMatchingAuthCookies(
  request: Request,
  matcher: (name: string) => boolean,
): BufferedCookie[] {
  const secure = isSecureCookieContext(request);
  const seen = new Set<string>();
  const cleared: BufferedCookie[] = [];
  for (const { name } of parseRequestCookies(request)) {
    if (!matcher(name) || seen.has(name)) continue;
    seen.add(name);
    cleared.push({
      name,
      value: "",
      options: {
        path: "/",
        sameSite: "lax",
        httpOnly: true,
        secure,
        maxAge: 0,
      },
    });
  }
  return cleared;
}

export function sanitizeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  if (raw.includes("\\") || /[\x00-\x1f\x7f]/.test(raw)) return "/";
  try {
    const base = "https://twiggy.invalid";
    const resolved = new URL(raw, base);
    if (resolved.origin !== base) return "/";
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return "/";
  }
}
