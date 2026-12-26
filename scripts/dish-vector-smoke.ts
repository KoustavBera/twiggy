import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  embeddingModel,
  embeddingVectorSchema,
} from "../backend/contracts/embedding";
import { migrationDatabase } from "../backend/db/migration-target";
import { dishEmbeddings } from "../backend/db/schema";

const pilotSchema = z.strictObject({
  query: embeddingVectorSchema,
  first: embeddingVectorSchema,
  second: embeddingVectorSchema,
});

async function run() {
  const fixturePath = process.argv[2];
  const first = [1, ...Array<number>(embeddingModel.dimensions - 1).fill(0)];
  const second = [0, 1, ...first.slice(2)];
  const pilot = fixturePath
    ? pilotSchema.parse(JSON.parse(readFileSync(fixturePath, "utf8")))
    : { query: first, first, second };
  const { db, close } = migrationDatabase();
  const modelVersion = `pilot/${randomUUID()}`;
  const rollback = new Error("Expected pilot rollback");
  let measured: { id: string; distance: number; dimensions: number }[] = [];

  try {
    const [extension] = await db.execute<{ extversion: string }>(
      sql`select extversion from pg_extension where extname = 'vector'`,
    );
    assert.ok(extension);

    const rows = await db
      .transaction(async (tx) => {
        await tx.insert(dishEmbeddings).values([
          {
            dish_id: "D0001",
            model_version: modelVersion,
            input_hash: "pilot-dosa",
            embedding: pilot.first,
          },
          {
            dish_id: "D0002",
            model_version: modelVersion,
            input_hash: "pilot-chicken",
            embedding: pilot.second,
          },
        ]);
        const distance = sql<number>`${dishEmbeddings.embedding}
        OPERATOR(extensions.<=>) ${JSON.stringify(pilot.query)}::extensions.vector`;
        const found = await tx
          .select({
            id: dishEmbeddings.dish_id,
            distance,
            dimensions: sql<number>`extensions.vector_dims(${dishEmbeddings.embedding})`,
          })
          .from(dishEmbeddings)
          .where(eq(dishEmbeddings.model_version, modelVersion))
          .orderBy(asc(distance), asc(dishEmbeddings.dish_id));
        assert.deepEqual(
          found.map((row) => row.id),
          ["D0001", "D0002"],
        );
        assert.ok(
          found.every((row) => row.dimensions === embeddingModel.dimensions),
        );
        assert.ok(found[0].distance < found[1].distance);
        measured = found;
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
        return measured;
      });
    const remaining = await db
      .select({ id: dishEmbeddings.dish_id })
      .from(dishEmbeddings)
      .where(eq(dishEmbeddings.model_version, modelVersion));
    assert.equal(remaining.length, 0);
    console.log(
      JSON.stringify({
        pgvector: extension.extversion,
        source: fixturePath ? "model pilot" : "synthetic",
        rows,
      }),
    );
  } finally {
    await close();
  }
}

run().catch((error: unknown) => {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  const code = (cause as { code?: unknown } | undefined)?.code;
  const suffix =
    typeof code === "string" && /^[A-Z0-9_]{2,20}$/.test(code)
      ? ` (${code})`
      : "";
  console.error(`Dish vector verification failed${suffix}`);
  process.exitCode = 1;
});
