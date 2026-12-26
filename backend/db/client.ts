import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export function databaseTls() {
  return {
    ca: readFileSync(join(process.cwd(), "backend/db/supabase-ca.crt"), "utf8"),
    rejectUnauthorized: true,
  };
}

export function openDatabase(connectionString: string | undefined) {
  if (!connectionString) {
    throw new Error("Missing PostgreSQL connection settings");
  }
  const client = postgres(connectionString, {
    ssl: databaseTls(),
    prepare: false,
    max: 1,
    connect_timeout: 10,
  });
  return { db: drizzle(client), close: () => client.end({ timeout: 5 }) };
}
