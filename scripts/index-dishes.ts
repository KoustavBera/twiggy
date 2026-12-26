import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { eq, sql } from "drizzle-orm";
import { encodeTexts } from "../backend/commerce/query-embedding";
import { loadCatalogue } from "../backend/db/catalogue";
import {
  indexVersion,
  planIndex,
  prepareDishes,
} from "../backend/db/dish-index";
import { migrationDatabase } from "../backend/db/migration-target";
import { dishEmbeddings } from "../backend/db/schema";

const BATCH_SIZE = 100;
const BATCH_PACE_MS = 62_000;

function readGeminiKey() {
  const key =
    process.env.GEMINI_API_KEY ??
    parseEnv(readFileSync(".env", "utf8")).GEMINI_API_KEY;
  if (!key?.trim()) {
    throw new Error("GEMINI_API_KEY is missing from environment and .env");
  }
  return key.trim();
}

async function encode(texts: string[], apiKey: string) {
  return encodeTexts(texts, "RETRIEVAL_DOCUMENT", {
    apiKey,
    onRetry: ({ status, waitSeconds, attempt, maxAttempts }) =>
      console.log(
        `Gemini rate limited (HTTP ${status}). Waiting ${waitSeconds}s before retry ${attempt}/${maxAttempts}...`,
      ),
  });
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
    const byTextRows = new Map<string, typeof pending>();
    for (const row of pending) {
      const group = byTextRows.get(row.text);
      if (group) group.push(row);
      else byTextRows.set(row.text, [row]);
    }
    const texts = [...byTextRows.keys()];
    console.log(
      `Reusing ${rows.length - pending.length} dishes. Encoding ${texts.length} distinct texts for ${pending.length} dishes.`,
    );

    let written = 0;
    let encodedTexts = 0;
    if (texts.length) {
      const apiKey = readGeminiKey();
      const totalBatches = Math.ceil(texts.length / BATCH_SIZE);
      for (let offset = 0; offset < texts.length; offset += BATCH_SIZE) {
        const batchIndex = offset / BATCH_SIZE + 1;
        const slice = texts.slice(offset, offset + BATCH_SIZE);
        const vectors = await encode(slice, apiKey);
        const byText = new Map(slice.map((text, i) => [text, vectors[i]]));
        const batchRows = slice.flatMap((text) => byTextRows.get(text) ?? []);
        const batchWritten = await db.transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext('twiggy.dish-index'))`,
          );
          await writeChanges(tx, batchRows, byText);
          return batchRows.length;
        });
        encodedTexts += slice.length;
        written += batchWritten;
        console.log(
          `Saved batch ${batchIndex}/${totalBatches} (${encodedTexts}/${texts.length} texts, ${written}/${pending.length} dishes).`,
        );
        if (offset + BATCH_SIZE < texts.length) {
          console.log(
            `Pacing ${BATCH_PACE_MS / 1000}s before batch ${batchIndex + 1}/${totalBatches} to stay within Gemini free-tier limit...`,
          );
          await new Promise((resolve) => setTimeout(resolve, BATCH_PACE_MS));
        }
      }
    }

    const verified = await db.select(fields).from(dishEmbeddings).where(version);
    assert.equal(verified.length, rows.length);
    assert.equal(planIndex(rows, verified, indexVersion).length, 0);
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
      const [replacement] = await encode([changed[0].text], readGeminiKey());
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
  const safeMessage =
    error instanceof Error && /^Gemini embedding /.test(error.message)
      ? ` ${error.message}.`
      : "";
  console.error(
    `Dish indexing failed${suffix}.${safeMessage} Check GEMINI_API_KEY and the database connection.`,
  );
  process.exitCode = 1;
});
