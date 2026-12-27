import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { parseGate1BackendEnv } from "../backend/config/env";
import { evalTokenResponseSchema } from "../backend/contracts/gate1";
import { openDatabase } from "../backend/db/client";
import { carts, profiles } from "../backend/db/schema";
import fixtures from "../tests/fixtures/gate1.json";

const authOptions = {
  auth: { persistSession: false, autoRefreshToken: false },
};

async function run() {
  const checkProfiles = process.argv.includes("--profiles");
  const endpoint = new URL(process.argv[2] ?? "http://127.0.0.1:3101");
  assert.ok(
    endpoint.protocol === "https:" ||
      endpoint.origin === "http://127.0.0.1:3101",
    "use the deployed HTTPS URL or the local smoke port",
  );
  const env = parseGate1BackendEnv(parseEnv(readFileSync(".env", "utf8")));
  const project = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
  const database = new URL(env.DATABASE_URL);
  assert.ok(
    database.hostname === `db.${project}.supabase.co` ||
      (database.hostname.endsWith(".pooler.supabase.com") &&
        database.username === `postgres.${project}`),
    "the database matches the configured Supabase project",
  );

  const auth = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    authOptions,
  ).auth;
  const admin = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY,
    authOptions,
  ).auth.admin;
  const { db, close } = openDatabase(env.DATABASE_URL, { pooled: false });
  const testUsers: string[] = [];
  const evalTokens: string[] = [];

  const initialize = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "twiggy-auth-smoke", version: "1" },
    },
  };
  const post = (path: string, body: object, token?: string) =>
    fetch(new URL(path, endpoint), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });

  function rejectStatus(response: Response, status: number, label: string) {
    if (response.status !== status) {
      throw new Error(
        `${label}: expected HTTP ${status}, received ${response.status}`,
      );
    }
  }

  const profileRequest = (token?: string, body?: object) =>
    fetch(new URL("/api/profile", endpoint), {
      method: body ? "PUT" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });

  const checkProfile = async (token: string, expected: object | null) => {
    const response = await profileRequest(token);
    rejectStatus(response, 200, "load commerce profile");
    assert.deepEqual(await response.json(), { profile: expected });
  };

  const checkMcp = async (token: string) => {
    const response = await post("/mcp", initialize, token);
    rejectStatus(response, 200, "authenticated MCP initialization");
    const message = await response.json();
    assert.ok(
      message.result?.serverInfo?.name === "twiggy",
      "expected Twiggy MCP handshake",
    );
  };

  try {
    if (checkProfiles)
      rejectStatus(await profileRequest(), 401, "unauthenticated profile");
    rejectStatus(await post("/mcp", initialize), 401, "missing bearer");
    rejectStatus(
      await post("/mcp", initialize, "malformed"),
      401,
      "malformed bearer",
    );
    const expired = Buffer.from(JSON.stringify({ exp: 1 })).toString(
      "base64url",
    );
    rejectStatus(
      await post("/mcp", initialize, `e30.${expired}.signature`),
      401,
      "expired bearer claim",
    );

    for (let i = 0; i < 2; i++) {
      const profile = fixtures.evalToken.request;
      const response = await post("/api/eval/token", profile);
      rejectStatus(response, 200, "eval-token exchange");
      const { token } = evalTokenResponseSchema.parse(await response.json());
      const { data, error } = await auth.getUser(token);
      assert.ok(
        !error && data.user?.app_metadata.twiggy_eval === true,
        "Supabase verified eval identity",
      );
      testUsers.push(data.user.id);
      evalTokens.push(token);
      const [stored] = await db
        .select()
        .from(profiles)
        .where(eq(profiles.userId, data.user.id));
      assert.ok(stored, "profile was stored");
      assert.deepEqual(
        stored.preferences,
        profile,
        "stored profile matches submitted preferences",
      );
      if (checkProfiles)
        await checkProfile(token, { ...profile, address: null });
      await checkMcp(token);
      if (i === 0) {
        const [header, payload, signature] = token.split(".");
        const forged = `${header}.${payload}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
        rejectStatus(
          await post("/mcp", initialize, forged),
          401,
          "invalid bearer signature",
        );
      }
    }
    assert.equal(
      new Set(testUsers).size,
      2,
      "identical eval profiles create distinct users",
    );
    console.log(
      "Verified two isolated eval identities, their persisted profiles, and MCP credential checks.",
    );

    if (!checkProfiles) {
      const seeded = {
        ...fixtures.viewCart.emptyCart,
        restaurant: { id: "fixture", name: "Fixture Restaurant" },
        items: [
          {
            dish_id: "fixture-dish",
            name: "Fixture dish",
            quantity: 2,
            unit_price: 75,
          },
        ],
        total: 150,
        eta_minutes: 20,
        revision: 1,
      };
      const updated = await db
        .update(carts)
        .set({ snapshot: seeded })
        .where(eq(carts.userId, testUsers[1]))
        .returning({ userId: carts.userId });
      assert.equal(updated.length, 1, "second user has a persisted cart");

      const rpc = async (method: string, token: string, params?: object) => {
        const started = performance.now();
        const response = await post(
          "/mcp",
          { jsonrpc: "2.0", id: 2, method, params },
          token,
        );
        rejectStatus(response, 200, method);
        const body = await response.text();
        if (method === "tools/call") {
          console.log(
            `MCP call: ${Math.round(performance.now() - started)} ms, ${Buffer.byteLength(body)} response bytes`,
          );
        }
        return JSON.parse(body);
      };
      const inventory = await rpc("tools/list", evalTokens[0]);
      const tool = inventory.result?.tools?.find(
        (entry: { name: string }) => entry.name === "view_cart",
      );
      assert.ok(
        tool?.inputSchema && tool?.outputSchema,
        "discovered typed view_cart",
      );
      // Deployed Gate 1 servers still return the stored fixture until add_to_cart ships.
      const hasCartWrites = inventory.result?.tools?.some(
        (entry: { name: string }) => entry.name === "add_to_cart",
      );
      const liveSeeded = hasCartWrites
        ? {
            ...seeded,
            eta_minutes: null,
            warnings: [
              {
                code: "dish_unavailable",
                message: "An item is no longer available.",
              },
            ],
          }
        : seeded;
      for (const [index, expected] of [
        fixtures.viewCart.emptyCart,
        liveSeeded,
      ].entries()) {
        const result = await rpc("tools/call", evalTokens[index], {
          name: "view_cart",
          arguments: {},
        });
        assert.deepEqual(
          result.result?.structuredContent,
          expected,
          "caller sees only their stored cart",
        );
      }
      const foreign = await rpc("tools/call", evalTokens[0], {
        name: "view_cart",
        arguments: { user_id: testUsers[1] },
      });
      assert.ok(
        foreign.error || foreign.result?.isError,
        "caller cannot pass a user ID",
      );
      const repeated = await rpc("tools/call", evalTokens[1], {
        name: "view_cart",
        arguments: {},
      });
      assert.deepEqual(
        repeated.result?.structuredContent,
        liveSeeded,
        "repeat read returns the same live view",
      );
      const [afterRead] = await db
        .select({ snapshot: carts.snapshot })
        .from(carts)
        .where(eq(carts.userId, testUsers[1]));
      assert.deepEqual(
        afterRead?.snapshot,
        seeded,
        "persisted seeded cart was unchanged",
      );
      console.log(
        "Verified MCP discovery, owner-scoped view_cart, and unchanged seeded cart.",
      );
    }

    const email = `login-check-${randomUUID()}@example.com`;
    const password = randomBytes(24).toString("base64url");
    const { data, error } = await admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    assert.ok(
      !error && data.user,
      "created a confirmed synthetic login account",
    );
    testUsers.push(data.user.id);
    const login = await post("/api/auth/login", { email, password });
    rejectStatus(login, 200, "Supabase login");
    const { token } = evalTokenResponseSchema.parse(await login.json());
    const actual = await auth.getUser(token);
    assert.ok(
      actual.data.user?.id === data.user.id,
      "normal login identity matches",
    );
    if (checkProfiles) {
      await checkProfile(token, null);
      const profile = {
        ...fixtures.evalToken.request,
        address: {
          label: "Synthetic delivery address",
          lat: 12.97,
          lng: 77.59,
        },
      };
      rejectStatus(
        await profileRequest(token, { ...profile, user_id: testUsers[0] }),
        400,
        "foreign profile owner",
      );
      rejectStatus(
        await profileRequest(token, profile),
        200,
        "save login profile",
      );
      const relogin = await post("/api/auth/login", { email, password });
      rejectStatus(relogin, 200, "profile owner relogin");
      const fresh = evalTokenResponseSchema.parse(await relogin.json());
      await checkProfile(fresh.token, profile);
      rejectStatus(
        await profileRequest(evalTokens[0], profile),
        200,
        "save eval delivery address",
      );
      await checkProfile(evalTokens[0], profile);
      await checkProfile(evalTokens[1], {
        ...fixtures.evalToken.request,
        address: null,
      });
      console.log(
        "Verified profile persistence after login and owner-scoped reads and writes for login and eval users.",
      );
    }
    await checkMcp(token);
    console.log(
      "Verified password login and authenticated MCP for a confirmed synthetic account.",
    );
  } finally {
    try {
      const cleanup = await Promise.allSettled(
        testUsers.map((id) => admin.deleteUser(id)),
      );
      if (
        cleanup.some(
          (result) => result.status === "rejected" || result.value.error,
        )
      ) {
        throw new Error("Synthetic account cleanup failed");
      }
    } finally {
      await close();
    }
  }
}

run().catch((error: unknown) => {
  // Print fixed check names and HTTP status only. Errors can otherwise contain tokens or credentials.
  if (
    error instanceof Error &&
    /: expected HTTP \d+, received \d+$/.test(error.message)
  ) {
    console.error(error.message);
  } else {
    console.error(
      "Auth smoke check failed. See server diagnostics for status and configuration only.",
    );
  }
  process.exitCode = 1;
});
