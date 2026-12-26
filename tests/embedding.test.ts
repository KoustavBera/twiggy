import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeVector } from "../backend/commerce/query-embedding";
import {
  embeddingModel,
  embeddingVectorSchema,
} from "../backend/contracts/embedding";

test("validates finite nonzero vectors for the pinned Gemini embedding model", () => {
  const vector = [1, ...Array<number>(383).fill(0)];
  assert.equal(embeddingModel.id, "gemini-embedding-001");
  assert.equal(embeddingModel.dimensions, 384);
  assert.deepEqual(embeddingVectorSchema.parse(vector), vector);
  assert.equal(embeddingVectorSchema.safeParse([1, 2]).success, false);
  assert.equal(
    embeddingVectorSchema.safeParse([Infinity, ...vector.slice(1)]).success,
    false,
  );
  assert.equal(
    embeddingVectorSchema.safeParse(vector.map(() => 0)).success,
    false,
  );
});

test("normalizes vectors to unit length and rejects zero vectors", () => {
  const normalized = normalizeVector([3, 4]);
  assert.ok(Math.abs(normalized[0] - 0.6) < 1e-12);
  assert.ok(Math.abs(normalized[1] - 0.8) < 1e-12);
  assert.throws(() => normalizeVector([0, 0]));
});
