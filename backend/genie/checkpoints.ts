import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { Pool } from "pg";
import { databaseTls } from "../db/client";

export const checkpointSchema = "twiggy_private";

export function openGenieCheckpointer(connectionString: string | undefined) {
  if (!connectionString) throw new Error("Missing Genie database connection");
  const url = new URL(connectionString);
  // node-postgres URL SSL options can override the supplied Supabase CA.
  for (const parameter of [
    "sslmode",
    "sslcert",
    "sslkey",
    "sslrootcert",
    "ssl",
  ]) {
    url.searchParams.delete(parameter);
  }
  const pool = new Pool({
    connectionString: url.href,
    ssl: databaseTls(),
    max: 3,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 10_000,
  });
  pool.on("error", () =>
    console.error("Genie checkpoint pool connection closed"),
  );
  return new PostgresSaver(pool, undefined, { schema: checkpointSchema });
}

export function genieThreadId(userId: string, conversationId: string) {
  return `genie:${userId}:${conversationId}`;
}
