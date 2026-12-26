import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "../app/api/health/route";
import {
  emptyCartSchema,
  evalTokenRequestSchema,
  evalTokenResponseSchema,
  viewCartArgumentsSchema,
} from "../backend/contracts/gate1";
import fixtures from "./fixtures/gate1.json";

test("the eval exchange preserves the profile and token fixtures", () => {
  const { request, response } = fixtures.evalToken;
  assert.deepEqual(evalTokenRequestSchema.parse(request), request);
  assert.deepEqual(evalTokenResponseSchema.parse(response), response);
  for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
    assert.equal(
      evalTokenRequestSchema.safeParse({ ...request, diet }).success,
      true,
    );
  }
  assert.equal(
    evalTokenRequestSchema.safeParse({ ...request, allergens: ["unknown"] })
      .success,
    false,
  );
  assert.equal(
    evalTokenRequestSchema.safeParse({ ...request, budget: "500" }).success,
    false,
  );
  assert.equal(evalTokenResponseSchema.safeParse({ token: "" }).success, false);
});

test("view_cart accepts an empty input and matches the empty cart fixture", () => {
  assert.deepEqual(
    viewCartArgumentsSchema.parse(fixtures.viewCart.arguments),
    {},
  );
  assert.equal(
    viewCartArgumentsSchema.safeParse({ user_id: "other" }).success,
    false,
  );
  const cart = fixtures.viewCart.emptyCart;
  assert.deepEqual(emptyCartSchema.parse(cart), cart);
  assert.equal(
    emptyCartSchema.safeParse({ ...cart, can_checkout: true }).success,
    false,
  );
});

test("the health route returns a process-only status", async () => {
  const response = GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("live configuration validates URLs and reports field names without values", async () => {
  const { parseGate1BackendEnv } = await import("../backend/config/env");
  const valid = {
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-public-key",
    SUPABASE_SECRET_KEY: "fixture-server-key",
    DATABASE_URL: "postgresql://localhost/twiggy",
  };
  assert.deepEqual(parseGate1BackendEnv(valid), valid);
  assert.throws(
    () =>
      parseGate1BackendEnv({
        ...valid,
        DATABASE_URL: "invalid-fixture-secret",
      }),
    /^Error: Invalid Gate 1 settings: DATABASE_URL$/,
  );
});
