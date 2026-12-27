import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

const globalPools = globalThis as typeof globalThis & {
  __twiggyPgPools?: Map<string, ReturnType<typeof postgres>>;
  __twiggySupabaseCa?: string;
};

function getPools() {
  if (!globalPools.__twiggyPgPools) {
    globalPools.__twiggyPgPools = new Map();
  }
  return globalPools.__twiggyPgPools;
}

export function databaseTls() {
  if (!globalPools.__twiggySupabaseCa) {
    globalPools.__twiggySupabaseCa = readFileSync(
      join(process.cwd(), "backend/db/supabase-ca.crt"),
      "utf8",
    );
  }
  return {
    ca: globalPools.__twiggySupabaseCa,
    rejectUnauthorized: true,
  };
}

export function openDatabase(
  connectionString: string | undefined,
  options?: { pooled?: boolean },
) {
  if (!connectionString) {
    throw new Error("Missing PostgreSQL connection settings");
  }
  const pooled = options?.pooled ?? true;
  if (!pooled) {
    const client = postgres(connectionString, {
      ssl: databaseTls(),
      prepare: false,
      max: 1,
      connect_timeout: 10,
    });
    return { db: drizzle(client), close: () => client.end({ timeout: 5 }) };
  }

  const pools = getPools();
  let client = pools.get(connectionString);
  if (!client) {
    client = postgres(connectionString, {
      ssl: databaseTls(),
      prepare: false,
      max: 3,
      idle_timeout: 20,
      connect_timeout: 10,
    });
    pools.set(connectionString, client);
  }
  return { db: drizzle(client), close: async () => undefined };
}

export async function closeDatabasePools() {
  const pools = getPools();
  const clients = Array.from(pools.values());
  pools.clear();
  await Promise.all(clients.map((client) => client.end({ timeout: 5 })));
}
