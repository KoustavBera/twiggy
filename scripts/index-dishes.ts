import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { eq, sql } from "drizzle-orm";
import {
  embeddingModel,
  embeddingVectorSchema,
} from "../backend/contracts/embedding";
import { loadCatalogue } from "../backend/db/catalogue";
import {
  indexVersion,
  planIndex,
  prepareDishes,
} from "../backend/db/dish-index";
import { migrationDatabase } from "../backend/db/migration-target";
import { dishEmbeddings } from "../backend/db/schema";

function encode(texts: string[]) {
  const output = execFileSync(
    ".twiggy/bin/python",
    ["scripts/encode_dishes.py"],
    {
      input: JSON.stringify({ ...embeddingModel, texts }),
      encoding: "utf8",
      maxBuffer: 48 * 1024 * 1024,
      env: { ...process.env, HF_HUB_OFFLINE: "1" },
    },
  );
  return embeddingVectorSchema
    .array()
    .length(texts.length)
    .parse(JSON.parse(output));
}

type Database = ReturnType<typeof migrationDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function writeChanges(
  tx: Transaction,
  changes: ReturnType<typeof prepareDishes>,
  byText: Map<string, number[]>,
) {
  for (let offset = 0; offset < changes.length; offset += 250) {
    const batch = changes.slice(offset, offset + 250).map((row) => {
      const embedding = byText.get(row.text);
      if (!embedding) throw new Error("Catalogue changed during indexing");
      return {
        dish_id: row.dish_id,
        input_hash: row.input_hash,
        model_version: indexVersion,
        embedding,
      };
    });
    await tx
      .insert(dishEmbeddings)
      .values(batch)
      .onConflictDoUpdate({
        target: [dishEmbeddings.dish_id, dishEmbeddings.model_version],
        set: {
          input_hash: sql`excluded.input_hash`,
          embedding: sql`excluded.embedding`,
        },
      });
  }
}

async function run() {
  const source = loadCatalogue();
  const rows = prepareDishes(source);
  const { db, close } = migrationDatabase();
  const version = eq(dishEmbeddings.model_version, indexVersion);
  const fields = {
    dish_id: dishEmbeddings.dish_id,
    input_hash: dishEmbeddings.input_hash,
    model_version: dishEmbeddings.model_version,
  };
  try {
    const stored = await db.select(fields).from(dishEmbeddings).where(version);
    const pending = planIndex(rows, stored, indexVersion);
    const texts = [...new Set(pending.map((row) => row.text))];
    console.log(
      `Reusing ${rows.length - pending.length} dishes. Encoding ${texts.length} distinct texts for ${pending.length} dishes.`,
    );
    const vectors = texts.length ? encode(texts) : [];
    const byText = new Map(texts.map((text, i) => [text, vectors[i]]));

    const written = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('twiggy.dish-index'))`,
      );
      const current = await tx
        .select(fields)
        .from(dishEmbeddings)
        .where(version);
      const changes = planIndex(rows, current, indexVersion);
      await writeChanges(tx, changes, byText);
      const verified = await tx
        .select(fields)
        .from(dishEmbeddings)
        .where(version);
      assert.equal(verified.length, rows.length);
      assert.equal(planIndex(rows, verified, indexVersion).length, 0);
      return changes.length;
    });
    console.log(
      `Verified ${rows.length} matching dish IDs and hashes. Wrote ${written} rows.`,
    );

    if (process.argv.includes("--verify-refresh")) {
      assert.equal(written, 0, "Run the initial index before verifying reuse");
      assert.equal(texts.length, 0);
      const sample = source.dishes[0];
      sample.name += " special";
      const changed = planIndex(
        prepareDishes(source),
        rows.map((row) => ({ ...row, model_version: indexVersion })),
        indexVersion,
      );
      assert.deepEqual(
        changed.map((row) => row.dish_id),
        [sample.id],
      );
      const [replacement] = encode([changed[0].text]);
      const rollback = new Error("Rollback refresh probe");
      try {
        await db.transaction(async (tx) => {
          const predicate = sql`${version} and ${dishEmbeddings.dish_id} = ${sample.id}`;
          const [before] = await tx
            .select()
            .from(dishEmbeddings)
            .where(predicate);
          await writeChanges(
            tx,
            changed,
            new Map([[changed[0].text, replacement]]),
          );
          const [after] = await tx
            .select()
            .from(dishEmbeddings)
            .where(predicate);
          assert.notDeepEqual(before.embedding, after.embedding);
          assert.equal(after.input_hash, changed[0].input_hash);
          throw rollback;
        });
      } catch (error) {
        if (error !== rollback) throw error;
      }
      const restored = await db
        .select(fields)
        .from(dishEmbeddings)
        .where(version);
      assert.equal(planIndex(rows, restored, indexVersion).length, 0);
      assert.equal(
        planIndex(rows, restored, indexVersion + "-changed").length,
        rows.length,
      );
      console.log(
        "Verified single-dish refresh, rollback and full invalidation on model version change.",
      );
    }
  } finally {
    await close();
  }
}

run().catch((error: unknown) => {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  const code = (cause as { code?: unknown } | undefined)?.code;
  const suffix =
    typeof code === "string" && /^[A-Z0-9_]{2,30}$/.test(code)
      ? ` (${code})`
      : "";
  console.error(
    `Dish indexing failed${suffix}. Check the pinned model cache, Python dependencies and database connection.`,
  );
  process.exitCode = 1;
});
