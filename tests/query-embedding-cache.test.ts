import assert from "node:assert/strict";
import { test } from "node:test";
import { createQueryEmbeddingCache } from "../backend/commerce/query-embedding-cache";

test("normalizes query text and bypasses entries for other model versions", async () => {
  const calls: string[] = [];
  const lookup = createQueryEmbeddingCache(async (text) => {
    calls.push(text);
    return [calls.length];
  });
  assert.deepEqual(await lookup("  Something  COMFORTING after work ", "v1"), {
    vector: [1],
    cache: "miss",
    embedding_calls: 1,
  });
  assert.deepEqual(await lookup("something comforting after work", "v1"), {
    vector: [1],
    cache: "hit",
    embedding_calls: 0,
  });
  assert.equal(
    (await lookup("something comforting after work", "v2")).cache,
    "miss",
  );
  assert.deepEqual(calls, [
    "something comforting after work",
    "something comforting after work",
  ]);
});

test("coalesces in-flight requests, expires entries and evicts least recently used entries", async () => {
  let now = 0;
  let calls = 0;
  const lookup = createQueryEmbeddingCache(async () => [++calls], {
    ttlMs: 100,
    maxEntries: 2,
    now: () => now,
  });
  const [cold, shared] = await Promise.all([
    lookup("light", "v1"),
    lookup("LIGHT", "v1"),
  ]);
  assert.equal(cold.embedding_calls, 1);
  assert.equal(shared.cache, "coalesced");
  assert.deepEqual(shared.vector, cold.vector);

  await lookup("hearty", "v1");
  assert.equal((await lookup("light", "v1")).cache, "hit");
  await lookup("refreshing", "v1");
  assert.equal((await lookup("hearty", "v1")).cache, "miss");
  now = 100;
  assert.equal((await lookup("hearty", "v1")).cache, "miss");
});

test("failed encoder calls are retried on the next request", async () => {
  let calls = 0;
  const lookup = createQueryEmbeddingCache(async () => {
    if (++calls === 1) throw new Error("encoder unavailable");
    return [2];
  });
  assert.deepEqual(await lookup("light", "v1"), {
    vector: null,
    cache: "miss",
    embedding_calls: 1,
  });
  assert.deepEqual(await lookup("light", "v1"), {
    vector: [2],
    cache: "miss",
    embedding_calls: 1,
  });
});

test("canonical Unicode variants share an entry and punctuation stays significant", async () => {
  const lookup = createQueryEmbeddingCache(async () => [1]);
  assert.equal((await lookup("café", "v1")).cache, "miss");
  assert.equal((await lookup("CAFE\u0301", "v1")).cache, "hit");
  assert.equal((await lookup("café?", "v1")).cache, "miss");
});
