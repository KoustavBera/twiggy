import assert from "node:assert/strict";
import test from "node:test";
import { POST as cartPost } from "../app/api/cart/route";
import { POST as chatPost } from "../app/api/chat/route";
import { POST as mcpCallPost } from "../app/api/mcp/call/route";
import { GET as profileGet, PUT as profilePut } from "../app/api/profile/route";
import { POST as searchPost } from "../app/api/restaurants/search/route";
import { POST as mcpPost } from "../app/mcp/route";

const SUPABASE_URL = "https://example.supabase.co";
const COOKIE_NAME = "sb-example-auth-token";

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
    id: "33333333-3333-4333-8333-333333333333",
    aud: "authenticated",
    role: "authenticated",
    email: "bff@example.test",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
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

function withEnv(t: test.TestContext) {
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

test("/mcp rejects cookie-only requests and stays strictly Bearer-only", async (t) => {
  withEnv(t);
  const cookie = `${COOKIE_NAME}=${encodeSessionCookie(fixtureSession())}`;
  const outbound = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("should not call Supabase for cookie-only /mcp");
  });

  const response = await mcpPost(
    new Request("https://app.example.test/mcp", {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );

  assert.equal(response.status, 401);
  assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer/);
  assert.equal(outbound.mock.callCount(), 0);
});

test("all browser-facing mutating routes reject cross-origin cookie requests with 403", async (t) => {
  withEnv(t);
  const cookie = `${COOKIE_NAME}=${encodeSessionCookie(fixtureSession())}`;
  const outbound = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("CSRF check must block before calling Supabase");
  });

  const cases = [
    [
      "PUT /api/profile",
      profilePut,
      "PUT",
      "https://app.example.test/api/profile",
    ],
    ["POST /api/cart", cartPost, "POST", "https://app.example.test/api/cart"],
    ["POST /api/chat", chatPost, "POST", "https://app.example.test/api/chat"],
    [
      "POST /api/restaurants/search",
      searchPost,
      "POST",
      "https://app.example.test/api/restaurants/search",
    ],
    [
      "POST /api/mcp/call",
      mcpCallPost,
      "POST",
      "https://app.example.test/api/mcp/call",
    ],
  ] as const;

  for (const [label, handler, method, url] of cases) {
    const response = await handler(
      new Request(url, {
        method,
        headers: {
          Origin: "https://evil.example",
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
    );
    assert.equal(response.status, 403, `${label} should reject cross-origin`);
  }
  assert.equal(outbound.mock.callCount(), 0);
});

test("invalid Authorization header never falls back to a valid cookie on BFF routes", async (t) => {
  withEnv(t);
  const cookie = `${COOKIE_NAME}=${encodeSessionCookie(fixtureSession())}`;
  const outbound = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("malformed Bearer must fail before calling Supabase");
  });

  for (const [handler, method, url] of [
    [profileGet, "GET", "https://app.example.test/api/profile"],
    [mcpCallPost, "POST", "https://app.example.test/api/mcp/call"],
    [chatPost, "POST", "https://app.example.test/api/chat"],
  ] as const) {
    const response = await handler(
      new Request(url, {
        method,
        headers: {
          Authorization: "Bearer broken",
          Cookie: cookie,
          Origin: "https://app.example.test",
          "Content-Type": "application/json",
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
    );
    assert.equal(response.status, 401);
  }
  assert.equal(outbound.mock.callCount(), 0);
});

test("POST /api/mcp/call strictly allowlists cart/checkout tools", async (t) => {
  withEnv(t);
  const session = fixtureSession();
  t.mock.method(globalThis, "fetch", async (input: URL | RequestInfo) => {
    assert.equal(String(input), `${SUPABASE_URL}/auth/v1/user`);
    return Response.json(session.user);
  });

  for (const name of ["search_restaurants", "cancel_order"]) {
    const response = await mcpCallPost(
      new Request("https://app.example.test/api/mcp/call", {
        method: "POST",
        headers: {
          Origin: "https://app.example.test",
          Cookie: `${COOKIE_NAME}=${encodeSessionCookie(session)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name, arguments: {} }),
      }),
    );
    assert.equal(response.status, 400, `${name} must be rejected`);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/i);
  }
});

test("POST /api/mcp/call dispatches allowlisted tools in-process through MCP with cookie auth", async (t) => {
  withEnv(t);
  const session = fixtureSession();
  t.mock.method(globalThis, "fetch", async (input: URL | RequestInfo) => {
    assert.equal(String(input), `${SUPABASE_URL}/auth/v1/user`);
    return Response.json(session.user);
  });

  for (const name of ["update_cart", "track_order", "get_order_history"]) {
    const response = await mcpCallPost(
      new Request("https://app.example.test/api/mcp/call", {
        method: "POST",
        headers: {
          Origin: "https://app.example.test",
          Cookie: `${COOKIE_NAME}=${encodeSessionCookie(session)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name, arguments: { limit: 0 } }),
      }),
    );
    assert.equal(response.status, 200, `${name} must reach MCP validation`);
    const payload = await response.json();
    assert.ok(payload.result?.isError || payload.error);
  }

  // view_cart hits the DB; here we confirm the BFF validates auth & dispatches
  // into serveMcp cleanly (producing a JSON-RPC result envelope even when DB is unset).
  const response = await mcpCallPost(
    new Request("https://app.example.test/api/mcp/call", {
      method: "POST",
      headers: {
        Origin: "https://app.example.test",
        Cookie: `${COOKIE_NAME}=${encodeSessionCookie(session)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "view_cart", arguments: {} }),
    }),
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/i);
  const payload = (await response.json()) as {
    jsonrpc: string;
    result?: { isError?: boolean; content?: Array<{ text: string }> };
  };
  assert.equal(payload.jsonrpc, "2.0");
  assert.ok(payload.result, "expected JSON-RPC result envelope from serveMcp");
});
