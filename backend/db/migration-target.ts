import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { openDatabase } from "./client";

export function migrationDatabase() {
  const { DIRECT_URL, NEXT_PUBLIC_SUPABASE_URL } = parseEnv(
    readFileSync(".env", "utf8"),
  );
  const project = /^([a-z0-9]+)\.supabase\.co$/.exec(
    URL.parse(NEXT_PUBLIC_SUPABASE_URL ?? "")?.hostname ?? "",
  )?.[1];
  const database = URL.parse(DIRECT_URL ?? "");
  const directHost = `db.${project}.supabase.co`;
  const poolerMatches =
    database?.hostname.endsWith(".pooler.supabase.com") &&
    database.username === `postgres.${project}` &&
    database.port !== "6543";
  if (
    !project ||
    !database ||
    !["postgres:", "postgresql:"].includes(database.protocol) ||
    (database.hostname !== directHost && !poolerMatches)
  ) {
    throw new Error(
      "Check that DIRECT_URL targets the configured Supabase project",
    );
  }
  return openDatabase(database.href);
}
