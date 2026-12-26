import assert from "node:assert/strict";
import test from "node:test";
import { POST as login } from "../app/api/auth/login/route";
import { POST as signup } from "../app/api/auth/signup/route";
import { POST as evalToken } from "../app/api/eval/token/route";
import { DELETE, GET, POST } from "../app/mcp/route";

function request(path: string, body: unknown) {
  return new Request(`https://example.test${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

test("auth endpoints reject invalid credentials and profiles without contacting Supabase", async () => {
  for (const handle of [login, signup, evalToken]) {
    const response = await handle(request("/api", { diet: "invalid" }));
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("every MCP transport method rejects missing or malformed bearer credentials", async () => {
  for (const [method, handle] of [
    ["GET", GET],
    ["POST", POST],
    ["DELETE", DELETE],
  ] as const) {
    for (const authorization of ["", "Bearer broken", "Basic abc"]) {
      const response = await handle(
        new Request("https://example.test/mcp", {
          method,
          headers: { Authorization: authorization },
        }),
      );
      assert.equal(response.status, 401);
      assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer/);
    }
  }
});

test("an expired bearer token is rejected before dispatch", async () => {
  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString("base64url");
  const token = `${encode({ alg: "ES256" })}.${encode({ exp: 1 })}.signature`;
  const response = await POST(
    new Request("https://example.test/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    }),
  );
  assert.equal(response.status, 401);
});

test("signup respects Supabase email confirmation and does not issue a token", async (t) => {
  const oldEnv = process.env;
  process.env = {
    ...oldEnv,
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-publishable-key",
    SUPABASE_SECRET_KEY: "fixture-secret-key",
    DATABASE_URL: "postgresql://localhost/twiggy",
  };
  t.after(() => {
    process.env = oldEnv;
  });
  const outbound = t.mock.method(
    globalThis,
    "fetch",
    async (input: URL | RequestInfo) => {
      assert.equal(String(input), "https://example.supabase.co/auth/v1/signup");
      return Response.json({
        user: { id: "fixture-user", identities: [] },
        session: null,
      });
    },
  );
  const response = await signup(
    request("/api/auth/signup", {
      email: "fixture@example.com",
      password: "password-fixture",
    }),
  );
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { confirmation_required: true });
  assert.equal(outbound.mock.callCount(), 1);
});
