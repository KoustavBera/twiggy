import assert from "node:assert/strict";
import test from "node:test";
import {
  GET as avatarGet,
  PUT as avatarPut,
} from "../app/api/profile/avatar/route";
import { PUT as profilePut } from "../app/api/profile/route";
import {
  ALL_AVATAR_IDS,
  avatarPreferenceSchema,
  defaultAvatarId,
  extractOAuthAvatarUrl,
  formatAvatarLabel,
  normalizeStoredAvatar,
  winkfoldAvatarIdSchema,
} from "../backend/contracts/avatar";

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

function fixtureSession(userMetadata: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 3600;
  const user = {
    id: "44444444-4444-4444-8444-444444444444",
    aud: "authenticated",
    role: "authenticated",
    email: "avatar@example.test",
    app_metadata: { provider: "google", providers: ["google"] },
    user_metadata: userMetadata,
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

test("defaultAvatarId is deterministic, belongs to the Winkfold catalog, and matches resolveAvatar", async () => {
  const first = defaultAvatarId("user-alpha-123");
  const second = defaultAvatarId("user-alpha-123");
  assert.equal(first, second);
  assert.ok(ALL_AVATAR_IDS.has(first));

  const { resolveAvatar } = await import("@winkfold/avatars/core");
  for (const seed of ["user-alpha-123", "test-user-1", "test-user-2", " "]) {
    assert.equal(
      defaultAvatarId(seed),
      resolveAvatar({ name: seed, variant: "all" }).id,
    );
  }
});

test("avatar schemas validate real Winkfold IDs and reject unknown fields", () => {
  assert.equal(
    winkfoldAvatarIdSchema.safeParse("doodles/winking").success,
    true,
  );
  assert.equal(
    winkfoldAvatarIdSchema.safeParse("custom/<script>alert(1)</script>")
      .success,
    false,
  );
  assert.equal(winkfoldAvatarIdSchema.safeParse("unknown/face").success, false);
  assert.deepEqual(
    avatarPreferenceSchema.parse({
      avatarId: "blocks/bright-eyed",
      useOauthAvatar: false,
    }),
    { avatarId: "blocks/bright-eyed", useOauthAvatar: false },
  );
  assert.equal(
    avatarPreferenceSchema.safeParse({
      avatarId: "blocks/bright-eyed",
      useOauthAvatar: false,
      user_id: "foreign",
    }).success,
    false,
  );
});

test("normalizeStoredAvatar falls back safely for null or invalid DB values", () => {
  const userId = "user-beta-456";
  const expectedDefault = defaultAvatarId(userId);
  assert.deepEqual(normalizeStoredAvatar(userId, null), {
    avatarId: expectedDefault,
    useOauthAvatar: true,
  });
  assert.deepEqual(
    normalizeStoredAvatar(userId, {
      avatarId: "not-a-real-avatar",
      useOauthAvatar: false,
    }),
    {
      avatarId: expectedDefault,
      useOauthAvatar: false,
    },
  );
  assert.deepEqual(
    normalizeStoredAvatar(userId, {
      avatarId: "profiles/tabby-cat",
      useOauthAvatar: false,
    }),
    {
      avatarId: "profiles/tabby-cat",
      useOauthAvatar: false,
    },
  );
  assert.equal(formatAvatarLabel("profiles/tabby-cat"), "Profiles · Tabby cat");
});

test("extractOAuthAvatarUrl accepts https avatar_url/picture and rejects unsafe URLs", () => {
  assert.equal(
    extractOAuthAvatarUrl({
      avatar_url: "https://lh3.googleusercontent.com/a/photo.png",
    }),
    "https://lh3.googleusercontent.com/a/photo.png",
  );
  assert.equal(
    extractOAuthAvatarUrl({
      picture: "https://avatars.githubusercontent.com/u/123?v=4",
    }),
    "https://avatars.githubusercontent.com/u/123?v=4",
  );
  assert.equal(
    extractOAuthAvatarUrl({ avatar_url: "http://insecure.example/a.png" }),
    null,
  );
  assert.equal(
    extractOAuthAvatarUrl({ avatar_url: "javascript:alert(1)" }),
    null,
  );
  assert.equal(
    extractOAuthAvatarUrl({
      avatar_url: `https://example.com/${"a".repeat(2050)}`,
    }),
    null,
  );
  assert.equal(extractOAuthAvatarUrl({}), null);
});

test("/api/profile/avatar enforces auth, CSRF, and strict avatar validation", async (t) => {
  withEnv(t);
  const anon = await avatarGet(
    new Request("https://app.example.test/api/profile/avatar"),
  );
  assert.equal(anon.status, 401);

  const session = fixtureSession({
    avatar_url: "https://lh3.googleusercontent.com/a/photo.png",
  });
  const cookie = `${COOKIE_NAME}=${encodeSessionCookie(session)}`;

  const csrf = await avatarPut(
    new Request("https://app.example.test/api/profile/avatar", {
      method: "PUT",
      headers: {
        Origin: "https://evil.example",
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        avatarId: "doodles/winking",
        useOauthAvatar: false,
      }),
    }),
  );
  assert.equal(csrf.status, 403);

  t.mock.method(globalThis, "fetch", async () => Response.json(session.user));

  const badAvatar = await avatarPut(
    new Request("https://app.example.test/api/profile/avatar", {
      method: "PUT",
      headers: {
        Origin: "https://app.example.test",
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        avatarId: "invalid/icon",
        useOauthAvatar: false,
      }),
    }),
  );
  assert.equal(badAvatar.status, 400);

  const badProfileAvatar = await profilePut(
    new Request("https://app.example.test/api/profile", {
      method: "PUT",
      headers: {
        Origin: "https://app.example.test",
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        city: "Bengaluru",
        diet: "veg",
        allergens: [],
        budget: 500,
        address: null,
        avatar: { avatarId: "invalid/icon", useOauthAvatar: false },
      }),
    }),
  );
  assert.equal(badProfileAvatar.status, 400);
});
