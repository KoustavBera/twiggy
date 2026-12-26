import assert from "node:assert/strict";
import test from "node:test";
import { GET, POST } from "../app/api/internal/profile-persistence/route";

const endpoint = "https://example.test/api/internal/profile-persistence";

test("persistence checks reject requests without a probe credential", async () => {
  for (const handle of [GET, POST]) {
    const response = await handle(new Request(endpoint));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("a malformed probe credential is rejected before database access", async () => {
  const response = await GET(
    new Request(endpoint, { headers: { Authorization: "Bearer guess" } }),
  );
  assert.equal(response.status, 401);
});

test("a malformed profile is rejected before database access", async () => {
  const response = await POST(
    new Request(endpoint, {
      method: "POST",
      headers: { Authorization: "Bearer " + "a".repeat(64) },
      body: JSON.stringify({ diet: "unknown" }),
    }),
  );
  assert.equal(response.status, 400);
});
