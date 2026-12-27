import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  closeDatabasePools,
  databaseTls,
  openDatabase,
} from "../backend/db/client";
import {
  clearClientCache,
  fetchSessionCached,
  getCachedChats,
  getCachedOrders,
  getCachedSession,
  invalidateCachedOrders,
  setCachedChats,
  setCachedOrders,
  setCachedSession,
  updateCachedSessionProfile,
} from "../frontend/client-cache";

const originalFetch = globalThis.fetch;

afterEach(async () => {
  clearClientCache();
  globalThis.fetch = originalFetch;
  await closeDatabasePools();
});

const userA = { id: "user-a", email: "a@example.com", avatarUrl: null };
const userB = { id: "user-b", email: "b@example.com", avatarUrl: null };
const profileA = {
  city: "Bengaluru",
  diet: "veg" as const,
  budget: 500,
  allergens: [],
  address: null,
};

test("client cache updates profile and isolates orders/chats per user", () => {
  setCachedSession({ authenticated: true, user: userA, profile: profileA });
  setCachedOrders(userA.id, [
    {
      order_id: "00000000-0000-4000-8000-000000000001",
      status: "PLACED",
      restaurant: { id: "R001", name: "Spice Club" },
      items: [{ dish_id: "D0001", name: "Idli", quantity: 2, unit_price: 100 }],
      total: 200,
      placed_at: "2026-12-27T00:00:00.000Z",
    },
  ]);
  setCachedChats(userA.id, [
    {
      id: "00000000-0000-4000-8000-000000000010",
      title: "Lunch",
      updatedAt: 100,
    },
  ]);

  updateCachedSessionProfile({ ...profileA, budget: 700 });
  assert.equal(getCachedSession()?.profile?.budget, 700);
  assert.equal(getCachedOrders(userA.id)?.length, 1);
  assert.equal(getCachedChats(userA.id)?.length, 1);

  invalidateCachedOrders(userA.id);
  assert.equal(getCachedOrders(userA.id), undefined);
  assert.equal(getCachedChats(userA.id)?.length, 1);

  setCachedSession({ authenticated: true, user: userB, profile: null });
  assert.equal(getCachedChats(userA.id), undefined);
  assert.equal(getCachedSession()?.user?.id, userB.id);
});

test("fetchSessionCached deduplicates in-flight requests and ignores stale post-logout responses", async () => {
  let calls = 0;
  let resolveFetch!: (value: Response) => void;
  globalThis.fetch = (() => {
    calls += 1;
    return new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
  }) as typeof fetch;

  const first = fetchSessionCached();
  const second = fetchSessionCached();
  assert.equal(calls, 1);

  resolveFetch(
    Response.json({ authenticated: true, user: userA, profile: profileA }),
  );
  const [r1, r2] = await Promise.all([first, second]);
  assert.deepEqual(r1, r2);
  assert.equal(getCachedSession()?.user?.id, userA.id);

  let resolveStale!: (value: Response) => void;
  globalThis.fetch = (() =>
    new Promise<Response>((resolve) => {
      resolveStale = resolve;
    })) as typeof fetch;

  const inflight = fetchSessionCached();
  clearClientCache();
  assert.equal(getCachedSession(), null);

  resolveStale(
    Response.json({ authenticated: true, user: userA, profile: profileA }),
  );
  await inflight;
  assert.equal(getCachedSession(), null);
});

test("openDatabase reuses pooled clients and caches TLS CA cert", async () => {
  const url = "postgres://postgres:secret@127.0.0.1:5432/postgres";
  const tls1 = databaseTls();
  const tls2 = databaseTls();
  assert.equal(tls1.ca, tls2.ca);
  assert.equal(tls1.rejectUnauthorized, true);

  const a = openDatabase(url);
  const b = openDatabase(url);
  assert.equal(a.db.$client, b.db.$client);
  await a.close();
  // Closing a pooled handle must not dispose the shared client.
  const c = openDatabase(url);
  assert.equal(c.db.$client, a.db.$client);

  const unpooled = openDatabase(url, { pooled: false });
  assert.notEqual(unpooled.db.$client, a.db.$client);
  await unpooled.close();
});
