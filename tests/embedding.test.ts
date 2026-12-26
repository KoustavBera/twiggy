import assert from "node:assert/strict";
import { test } from "node:test";
import {
  embeddingModel,
  embeddingVectorSchema,
} from "../backend/contracts/embedding";

test("validates finite nonzero vectors for the pinned MiniLM model", () => {
  const vector = [1, ...Array<number>(383).fill(0)];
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
