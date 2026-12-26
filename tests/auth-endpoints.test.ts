import assert from "node:assert/strict";
import test from "node:test";
import { POST as login } from "../app/api/auth/login/route";
import { POST as logout } from "../app/api/auth/logout/route";
import { GET as oauth } from "../app/api/auth/oauth/route";
import { GET as session } from "../app/api/auth/session/route";
import { POST as signup } from "../app/api/auth/signup/route";
import { GET as callback } from "../app/auth/callback/route";
import { resolveAuthOrigin } from "../backend/auth/cookies";

const SUPABASE_URL = "https://example.supabase.co";
const COOKIE_NAME = "sb-example-auth-token";
const VERIFIER_COOKIE = "sb-example-auth-token-code-verifier";

function encodeJwt(payload: object) {
  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString("base64url");
  return `${encode({ alg: "ES256", typ: "JWT" })}.${encode(payload)}.signature`;
}

function encodeSessionCookie(sessionObj: object) {
  return `base64-${Buffer.from(JSON.stringify(sessionObj), "utf8").toString("base64url")}`;
}

function fixtureSession() {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 3600;
  const user = {
    id: "22222222-2222-4222-8222-222222222222",
    aud: "authenticated",
    role: "authenticated",
    email: "oauth-user@example.test",
    app_metadata: { provider: "google", providers: ["google"] },
    user_metadata: { full_name: "OAuth User" },
    created_at: "2026-12-27T00:00:00.000Z",
    updated_at: "2026-12-27T00:00:00.000Z",
  };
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

function withEnv(t: test.TestContext, overrides: Record<string, string> = {}) {
  const oldEnv = process.env;
  process.env = {
    ...oldEnv,
    NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-publishable-key",
    APP_URL: "https://app.example.test",
    ...overrides,
  };
  t.after(() => {
    process.env = oldEnv;
  });
}

test("resolveAuthOrigin preserves loopback origins and pins APP_URL otherwise", (t) => {
  withEnv(t);
  assert.equal(
    resolveAuthOrigin(new Request("http://localhost:3101/api/auth/oauth")),
    "http://localhost:3101",
  );
  assert.equal(
    resolveAuthOrigin(new Request("http://127.0.0.1:3000/auth/callback")),
    "http://127.0.0.1:3000",
  );
  // Preserve exact loopback Host header when Next.js rewrites request.url to localhost.
  assert.equal(
    resolveAuthOrigin(
      new Request("http://localhost:3101/api/auth/oauth", {
        headers: { Host: "127.0.0.1:3101" },
      }),
    ),
    "http://127.0.0.1:3101",
  );
  assert.equal(
    resolveAuthOrigin(new Request("https://spoofed.example/api/auth/oauth")),
    "https://app.example.test",
  );
});

test("POST /api/auth/login sets httpOnly cookies while keeping { token } JSON contract", async (t) => {
  withEnv(t);
  const fixture = fixtureSession();
  t.mock.method(globalThis, "fetch", async (input: URL | RequestInfo) => {
    assert.match(
      String(input),
      /^https:\/\/example\.supabase\.co\/auth\/v1\/token\?grant_type=password$/,
    );
    return Response.json(fixture);
  });

  const response = await login(
    new Request("https://app.example.test/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: "oauth-user@example.test",
        password: "password-fixture",
      }),
    }),
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/i);
  assert.deepEqual(await response.json(), { token: fixture.access_token });
  const setCookies = response.headers.getSetCookie();
  assert.ok(setCookies.length >= 1, "expected session Set-Cookie");
  assert.match(setCookies[0], /^sb-example-auth-token(\.0)?=/);
  assert.match(setCookies[0], /HttpOnly/i);
  assert.match(setCookies[0], /SameSite=Lax/i);
  assert.match(setCookies[0], /Path=\//i);
});

test("POST /api/auth/signup sets httpOnly cookie when session returned and none on 202 confirmation", async (t) => {
  withEnv(t);
  const fixture = fixtureSession();
  let returnSession = false;
  t.mock.method(globalThis, "fetch", async (input: URL | RequestInfo) => {
    assert.equal(String(input), `${SUPABASE_URL}/auth/v1/signup`);
    return Response.json(
      returnSession ? fixture : { user: fixture.user, session: null },
    );
  });

  const pending = await signup(
    new Request("https://app.example.test/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        email: "oauth-user@example.test",
        password: "password-fixture",
      }),
    }),
  );
  assert.equal(pending.status, 202);
  assert.deepEqual(await pending.json(), { confirmation_required: true });
  assert.equal(pending.headers.getSetCookie().length, 0);

  returnSession = true;
  const created = await signup(
    new Request("https://app.example.test/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        email: "oauth-user@example.test",
        password: "password-fixture",
      }),
    }),
  );
  assert.equal(created.status, 201);
  assert.deepEqual(await created.json(), { token: fixture.access_token });
  assert.ok(created.headers.getSetCookie().length >= 1);
  assert.match(created.headers.getSetCookie()[0], /HttpOnly/i);
});

test("GET /api/auth/session returns unauthenticated without cookies or on invalid Bearer", async (t) => {
  withEnv(t);
  const outbound = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("should not call Supabase");
  });

  const anon = await session(
    new Request("https://app.example.test/api/auth/session"),
  );
  assert.equal(anon.status, 200);
  assert.match(anon.headers.get("cache-control") ?? "", /no-store/i);
  assert.deepEqual(await anon.json(), { authenticated: false });
  assert.equal(outbound.mock.callCount(), 0);

  const validCookie = `${COOKIE_NAME}=${encodeSessionCookie(fixtureSession())}`;
  const badBearer = await session(
    new Request("https://app.example.test/api/auth/session", {
      headers: {
        Authorization: "Bearer malformed",
        Cookie: validCookie,
      },
    }),
  );
  assert.equal(badBearer.status, 200);
  assert.deepEqual(await badBearer.json(), { authenticated: false });
  assert.equal(outbound.mock.callCount(), 0);
});

test("POST /api/auth/logout enforces CSRF Origin and clears chunked session cookies", async (t) => {
  withEnv(t);
  const csrf = await logout(
    new Request("https://app.example.test/api/auth/logout", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    }),
  );
  assert.equal(csrf.status, 403);

  let logoutCalls = 0;
  t.mock.method(globalThis, "fetch", async (input: URL | RequestInfo) => {
    const url = String(input);
    if (url.includes("/auth/v1/logout")) {
      logoutCalls += 1;
      return new Response(null, { status: 204 });
    }
    return Response.json(fixtureSession().user);
  });

  const response = await logout(
    new Request("https://app.example.test/api/auth/logout", {
      method: "POST",
      headers: {
        Origin: "https://app.example.test",
        Cookie: `${COOKIE_NAME}.0=part0; ${COOKIE_NAME}.1=part1`,
      },
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { signed_out: true });
  assert.match(response.headers.get("cache-control") ?? "", /no-store/i);
  const setCookies = response.headers.getSetCookie();
  assert.ok(setCookies.some((c) => c.startsWith(`${COOKIE_NAME}.0=;`)));
  assert.ok(setCookies.some((c) => c.startsWith(`${COOKIE_NAME}.1=;`)));
  for (const cookie of setCookies) {
    assert.match(cookie, /Max-Age=0/i);
    assert.match(cookie, /HttpOnly/i);
  }
  assert.equal(logoutCalls, 0);
});

test("GET /api/auth/oauth validates provider, sanitizes next, and sets httpOnly PKCE verifier cookie", async (t) => {
  withEnv(t);
  const bad = await oauth(
    new Request("https://app.example.test/api/auth/oauth?provider=facebook"),
  );
  assert.equal(bad.status, 400);

  const missing = await oauth(
    new Request("https://app.example.test/api/auth/oauth"),
  );
  assert.equal(missing.status, 400);

  const response = await oauth(
    new Request(
      "https://app.example.test/api/auth/oauth?provider=google&next=//evil.example/steal",
    ),
  );
  assert.equal(response.status, 302);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/i);
  const location = new URL(response.headers.get("location") ?? "");
  assert.equal(location.origin, SUPABASE_URL);
  assert.equal(location.pathname, "/auth/v1/authorize");
  assert.equal(location.searchParams.get("provider"), "google");
  assert.equal(
    location.searchParams.get("redirect_to"),
    "https://app.example.test/auth/callback",
  );
  assert.equal(location.searchParams.get("code_challenge_method"), "s256");

  const setCookies = response.headers.getSetCookie();
  assert.ok(
    setCookies.some((c) => c.startsWith(`${VERIFIER_COOKIE}=`)),
    "expected PKCE code-verifier cookie",
  );
  assert.match(setCookies[0], /HttpOnly/i);
});

test("GET /auth/callback handles error/missing code, exchanges PKCE code, and prevents open redirects", async (t) => {
  withEnv(t);

  // Missing code clears verifier cookie and redirects to oauth_failed.
  const missing = await callback(
    new Request("https://app.example.test/auth/callback", {
      headers: { Cookie: `${VERIFIER_COOKIE}=base64-ImZpeHR1cmUi` },
    }),
  );
  assert.equal(missing.status, 302);
  assert.equal(
    missing.headers.get("location"),
    "https://app.example.test/?auth_error=oauth_failed",
  );
  assert.ok(
    missing.headers
      .getSetCookie()
      .some(
        (c) => c.startsWith(`${VERIFIER_COOKIE}=;`) && /Max-Age=0/i.test(c),
      ),
  );

  // Successful PKCE exchange uses verifier cookie, sets httpOnly session cookie, clears verifier, sanitizes next.
  const fixture = fixtureSession();
  const verifierCookieValue = `base64-${Buffer.from(JSON.stringify("fixture-pkce-verifier"), "utf8").toString("base64url")}`;
  let sawPkceBody = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/token?grant_type=pkce")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          auth_code?: string;
          code_verifier?: string;
        };
        assert.equal(body.auth_code, "valid-auth-code");
        assert.equal(body.code_verifier, "fixture-pkce-verifier");
        sawPkceBody = true;
        return Response.json(fixture);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  );

  const success = await callback(
    new Request(
      "https://app.example.test/auth/callback?code=valid-auth-code&next=//evil.example",
      {
        headers: { Cookie: `${VERIFIER_COOKIE}=${verifierCookieValue}` },
      },
    ),
  );
  assert.equal(sawPkceBody, true);
  assert.equal(success.status, 302);
  assert.equal(success.headers.get("location"), "https://app.example.test/");
  assert.match(success.headers.get("cache-control") ?? "", /no-store/i);
  const setCookies = success.headers.getSetCookie();
  assert.ok(
    setCookies.some(
      (c) => /^sb-example-auth-token(\.0)?=/.test(c) && /HttpOnly/i.test(c),
    ),
  );
  assert.ok(
    setCookies.some(
      (c) => c.startsWith(`${VERIFIER_COOKIE}=;`) && /Max-Age=0/i.test(c),
    ),
  );
});
