import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { sql } from "drizzle-orm";
import { openDatabase } from "../backend/db/client";
import { verifiedDatabaseUrl } from "../backend/db/migration-target";
import { openGenieCheckpointer } from "../backend/genie/checkpoints";

async function setup() {
  const env = parseEnv(readFileSync(".env", "utf8"));
  const url = verifiedDatabaseUrl(env, "DIRECT_URL");
  verifiedDatabaseUrl(env, "DATABASE_URL");
  const { db, close } = openDatabase(url, { pooled: false });
  const saver = openGenieCheckpointer(url);
  try {
    const [target] = await db.execute(
      sql`select count(*)::int as dishes from twiggy_private.dishes`,
    );
    if (target?.dishes !== 3000) throw new Error("Twiggy catalogue not found");
    await saver.setup();
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        REVOKE ALL ON twiggy_private.checkpoints, twiggy_private.checkpoint_blobs,
          twiggy_private.checkpoint_writes, twiggy_private.checkpoint_migrations
        FROM PUBLIC, anon, authenticated
      `);
      for (const table of [
        "checkpoints",
        "checkpoint_blobs",
        "checkpoint_writes",
        "checkpoint_migrations",
      ]) {
        await tx.execute(
          sql`ALTER TABLE twiggy_private.${sql.identifier(table)} ENABLE ROW LEVEL SECURITY`,
        );
      }
    });
    console.log(
      "Genie checkpoints initialized on the verified Twiggy Supabase project",
    );
  } finally {
    await Promise.all([saver.end(), close()]);
  }
}

setup().catch(() => {
  console.error(
    "Genie checkpoint setup failed. Verify the Supabase target and database access.",
  );
  process.exitCode = 1;
});
