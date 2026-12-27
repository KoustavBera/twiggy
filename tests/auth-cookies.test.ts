import assert from "node:assert/strict";
import test from "node:test";
import { verifyBearer, verifyRequestIdentity } from "../backend/auth/bearer";
import {
  applyBufferedCookies,
  DEFAULT_SESSION_MAX_AGE_SECONDS,
  hasSupabaseAuthCookie,
  isSameOriginRequest,
  isSecureCookieContext,
  sanitizeNextPath,
  sessionCookieOptions,
} from "../backend/auth/cookies";
import { config as proxyConfig } from "../proxy";

const SUPABASE_URL = "https://example.supabase.co";
const COOKIE_NAME = "sb-example-auth-token";

function encodeJwt(payload: object) {
  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString("base64url");
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode(payload)}.signature`;
}

function encodeSessionCookie(session: object) {
  return `base64-${Buffer.from(JSON.stringify(session), "utf8").toString("base64url")}`;
}

function fixtureUser() {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    aud: "authenticated",
    role: "authenticated",
    email: "user@example.test",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    created_at: "2026-12-27T00:00:00.000Z",
    updated_at: "2026-12-27T00:00:00.000Z",
  };
}

function fixtureSession(expiresOffsetSeconds = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + expiresOffsetSeconds;
  const user = fixtureUser();
  return {
    access_token: encodeJwt({
      iss: `${SUPABASE_URL}/auth/v1`,
      sub: user.id,
      aud: "authenticated",
      role: "authenticated",
      email: user.email,
      iat: now,
      exp,
    }),
    refresh_token: "fixture-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user,
  };
}

function withSupabaseEnv(t: test.TestContext) {
  const oldEnv = process.env;
  process.env = {
    ...oldEnv,
    NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-publishable-key",
    APP_URL: "https://app.example.test",
  };
  t.after(() => {
    process.env = oldEnv;
  });
}

test("session cookie options enforce httpOnly, lax sameSite, root path, and 400-day cap", () => {
  assert.deepEqual(sessionCookieOptions(true), {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure: true,
    maxAge: DEFAULT_SESSION_MAX_AGE_SECONDS,
  });
  assert.equal(sessionCookieOptions(false).secure, false);
});

test("isSecureCookieContext only allows insecure cookies off-production or on loopback HTTP", (t) => {
  const oldEnv = process.env;
  t.after(() => {
    process.env = oldEnv;
  });
  process.env = { ...oldEnv, NODE_ENV: "production" };
  assert.equal(
    isSecureCookieContext(new Request("https://twiggy.example/api/profile")),
    true,
  );
  assert.equal(
    isSecureCookieContext(new Request("http://twiggy.example/api/profile")),
    true,
  );
  assert.equal(
    isSecureCookieContext(new Request("http://localhost:3000/api/profile")),
    false,
  );
  assert.equal(
    isSecureCookieContext(new Request("http://127.0.0.1:3000/api/profile")),
    false,
  );
  process.env = { ...oldEnv, NODE_ENV: "development" };
  assert.equal(
    isSecureCookieContext(new Request("https://twiggy.example/api/profile")),
    false,
  );
});

test("applyBufferedCookies preserves multiple chunked cookies and works with immutable redirect responses", () => {
  const redirect = Response.redirect("https://example.test/", 302);
  const updated = applyBufferedCookies(
    redirect,
    [
      {
        name: `${COOKIE_NAME}.0`,
        value: "chunk0",
        options: {
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          secure: true,
        },
      },
      {
        name: `${COOKIE_NAME}.1`,
        value: "chunk1",
        options: {
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          secure: true,
        },
      },
    ],
    {
      "Cache-Control":
        "private, no-cache, no-store, must-revalidate, max-age=0",
    },
  );
  assert.equal(updated.status, 302);
  assert.equal(updated.headers.get("location"), "https://example.test/");
  const setCookies = updated.headers.getSetCookie();
  assert.equal(setCookies.length, 2);
  assert.match(setCookies[0], /^sb-example-auth-token\.0=chunk0;/);
  assert.match(setCookies[0], /HttpOnly/i);
  assert.match(setCookies[1], /^sb-example-auth-token\.1=chunk1;/);
  assert.equal(
    updated.headers.get("cache-control"),
    "private, no-cache, no-store, must-revalidate, max-age=0",
  );
});

test("isSameOriginRequest enforces Origin/Referer allowlist and rejects cross-origin or missing headers", (t) => {
  withSupabaseEnv(t);
  assert.equal(
    isSameOriginRequest(
      new Request("https://twiggy.example/api/profile", {
        method: "PUT",
        headers: { Origin: "https://twiggy.example" },
      }),
    ),
    true,
  );
  assert.equal(
    isSameOriginRequest(
      new Request("https://twiggy.example/api/profile", {
        method: "PUT",
        headers: { Origin: "https://app.example.test" },
      }),
    ),
    true,
  );
  assert.equal(
    isSameOriginRequest(
      new Request("https://twiggy.example/api/profile", {
        method: "PUT",
        headers: { Referer: "https://twiggy.example/chat" },
      }),
    ),
    true,
  );
  assert.equal(
    isSameOriginRequest(
      new Request("https://twiggy.example/api/profile", {
        method: "PUT",
        headers: { Origin: "https://evil.example" },
      }),
    ),
    false,
  );
  assert.equal(
    isSameOriginRequest(
      new Request("https://twiggy.example/api/profile", {
        method: "PUT",
        headers: { Origin: "null" },
      }),
    ),
    false,
  );
  assert.equal(
    isSameOriginRequest(
      new Request("https://twiggy.example/api/profile", { method: "PUT" }),
    ),
    false,
  );
  // Next.js loopback rewrite: request.url has localhost while Host/Origin are 127.0.0.1.
  assert.equal(
    isSameOriginRequest(
      new Request("http://localhost:3101/api/mcp/call", {
        method: "POST",
        headers: {
          Host: "127.0.0.1:3101",
          Origin: "http://127.0.0.1:3101",
        },
      }),
    ),
    true,
  );
  // Cross-scheme downgrade is rejected even when host matches.
  assert.equal(
    isSameOriginRequest(
      new Request("https://twiggy.example/api/mcp/call", {
        method: "POST",
        headers: {
          Host: "twiggy.example",
          Origin: "http://twiggy.example",
        },
      }),
    ),
    false,
  );
});

test("sanitizeNextPath allows only single-slash relative paths", () => {
  assert.equal(sanitizeNextPath("/"), "/");
  assert.equal(sanitizeNextPath("/orders?id=1#top"), "/orders?id=1#top");
  assert.equal(sanitizeNextPath(null), "/");
  assert.equal(sanitizeNextPath(""), "/");
  assert.equal(sanitizeNextPath("//evil.example"), "/");
  assert.equal(sanitizeNextPath("https://evil.example/cb"), "/");
  assert.equal(sanitizeNextPath("/\\evil.example"), "/");
  assert.equal(sanitizeNextPath("/ok\nheader"), "/");
});

test("hasSupabaseAuthCookie detects sb- prefixed cookies only", () => {
  assert.equal(
    hasSupabaseAuthCookie(new Request("https://example.test/")),
    false,
  );
  assert.equal(
    hasSupabaseAuthCookie(
      new Request("https://example.test/", {
        headers: { Cookie: "theme=dark" },
      }),
    ),
    false,
  );
  assert.equal(
    hasSupabaseAuthCookie(
      new Request("https://example.test/", {
        headers: { Cookie: `${COOKIE_NAME}.0=abc` },
      }),
    ),
    true,
  );
});

test("verifyRequestIdentity verifies cookie session, enforces CSRF, ignores cookies on invalid Bearer, and refreshes expired tokens", async (t) => {
  withSupabaseEnv(t);
  const validSession = fixtureSession(3600);
  const validCookie = `${COOKIE_NAME}=${encodeSessionCookie(validSession)}`;

  let authCalls = 0;
  t.mock.method(globalThis, "fetch", async (input: URL | RequestInfo) => {
    authCalls += 1;
    const url = String(input);
    if (url.endsWith("/auth/v1/user")) {
      return Response.json(validSession.user);
    }
    if (url.includes("/auth/v1/token?grant_type=refresh_token")) {
      return Response.json(fixtureSession(3600));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });

  // verifyBearer stays strictly Bearer-only and ignores valid cookies.
  assert.equal(
    await verifyBearer(
      new Request("https://example.test/mcp", {
        headers: { Cookie: validCookie },
      }),
    ),
    null,
  );
  assert.equal(authCalls, 0);

  // Invalid Authorization header must NEVER fall back to a valid cookie.
  const rejected = await verifyRequestIdentity(
    new Request("https://example.test/api/profile", {
      method: "GET",
      headers: {
        Authorization: "Bearer invalid-token",
        Cookie: validCookie,
      },
    }),
  );
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.status, 401);

  // Cross-origin cookie mutation is rejected with 403 before calling Supabase.
  const csrfBlocked = await verifyRequestIdentity(
    new Request("https://example.test/api/profile", {
      method: "PUT",
      headers: {
        Origin: "https://evil.example",
        Cookie: validCookie,
      },
    }),
  );
  assert.equal(csrfBlocked.ok, false);
  if (!csrfBlocked.ok) assert.equal(csrfBlocked.status, 403);
  assert.equal(authCalls, 0);

  // Explicit Bearer mutation without Origin still succeeds (non-browser clients).
  const bearerOk = await verifyRequestIdentity(
    new Request("https://example.test/api/profile", {
      method: "PUT",
      headers: { Authorization: `Bearer ${validSession.access_token}` },
    }),
  );
  assert.equal(bearerOk.ok, true);
  if (bearerOk.ok) {
    assert.equal(bearerOk.identity.authMethod, "bearer");
    assert.equal(bearerOk.identity.userId, validSession.user.id);
  }

  // Same-origin cookie mutation succeeds.
  const cookieOk = await verifyRequestIdentity(
    new Request("https://example.test/api/profile", {
      method: "PUT",
      headers: {
        Origin: "https://example.test",
        Cookie: validCookie,
      },
    }),
  );
  assert.equal(cookieOk.ok, true);
  if (cookieOk.ok) {
    assert.equal(cookieOk.identity.authMethod, "cookie");
    assert.equal(cookieOk.identity.userId, validSession.user.id);
    assert.equal(cookieOk.identity.token, validSession.access_token);
  }

  // Expired access token in cookie refreshes via refresh_token and emits httpOnly Set-Cookie.
  const expiredSession = fixtureSession(-600);
  const refreshed = await verifyRequestIdentity(
    new Request("https://example.test/api/profile", {
      method: "GET",
      headers: {
        Cookie: `${COOKIE_NAME}=${encodeSessionCookie(expiredSession)}`,
      },
    }),
  );
  assert.equal(refreshed.ok, true);
  if (refreshed.ok) {
    assert.notEqual(refreshed.identity.token, expiredSession.access_token);
    const response = refreshed.identity.applyCookies(
      Response.json({ ok: true }),
    );
    const setCookies = response.headers.getSetCookie();
    assert.ok(setCookies.length >= 1, "expected refreshed Set-Cookie header");
    assert.match(setCookies[0], /HttpOnly/i);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/i);
  }
});

test("proxy matcher excludes /mcp, /api/*, and static assets", () => {
  assert.equal(proxyConfig.matcher.length, 1);
  // Next.js matcher syntax wraps the segment regex inside "/(...)".
  const raw = proxyConfig.matcher[0];
  const regex = new RegExp(`^${raw}$`);

  assert.equal(regex.test("/"), true);
  assert.equal(regex.test("/settings"), true);
  assert.equal(regex.test("/orders"), true);
  assert.equal(regex.test("/auth/callback"), true);

  assert.equal(regex.test("/mcp"), false);
  assert.equal(regex.test("/mcp/stream"), false);
  assert.equal(regex.test("/api/profile"), false);
  assert.equal(regex.test("/api/chat"), false);
  assert.equal(regex.test("/api/auth/session"), false);
  assert.equal(regex.test("/api/health"), false);
  assert.equal(regex.test("/api/eval/token"), false);
  assert.equal(regex.test("/api/internal/profile-persistence"), false);
  assert.equal(regex.test("/_next/static/chunk.js"), false);
  assert.equal(regex.test("/_next/image"), false);
  assert.equal(regex.test("/favicon.ico"), false);
  assert.equal(regex.test("/logo.svg"), false);
});
