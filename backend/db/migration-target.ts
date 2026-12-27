import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { openDatabase } from "./client";

export function migrationDatabase() {
  const env = parseEnv(readFileSync(".env", "utf8"));
  return openDatabase(verifiedDatabaseUrl(env, "DIRECT_URL"), {
    pooled: false,
  });
}

export function verifiedDatabaseUrl(
  env: Record<string, string | undefined>,
  key: "DATABASE_URL" | "DIRECT_URL",
) {
  const project = /^([a-z0-9]+)\.supabase\.co$/.exec(
    URL.parse(env.NEXT_PUBLIC_SUPABASE_URL ?? "")?.hostname ?? "",
  )?.[1];
  const database = URL.parse(env[key] ?? "");
  const directHost = `db.${project}.supabase.co`;
  const poolerMatches =
    database?.hostname.endsWith(".pooler.supabase.com") &&
    database.username === `postgres.${project}` &&
    (key === "DATABASE_URL" || database.port !== "6543");
  if (
    !project ||
    !database ||
    !["postgres:", "postgresql:"].includes(database.protocol) ||
    (database.hostname !== directHost && !poolerMatches)
  ) {
    throw new Error(
      `Check that ${key} targets the configured Supabase project`,
    );
  }
  return database.href;
}
