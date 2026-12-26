/** Run the real MCP handlers over loopback with an isolated missing index version. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { parseEnv } from "node:util";
import { migrationDatabase } from "../backend/db/migration-target";
import { dishEmbeddings } from "../backend/db/schema";

async function start() {
  const auditPath = process.env.TWIGGY_BASELINE_AUDIT;
  assert.ok(auditPath && process.env.TWIGGY_FALLBACK_SMOKE === "1");
  const env = parseEnv(readFileSync(".env", "utf8"));
  for (const name of [
    "DATABASE_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_SECRET_KEY",
    "GEMINI_API_KEY",
  ] as const) {
    assert.ok(env[name], `Missing ${name}`);
    process.env[name] = env[name];
  }

  const project = /^([a-z0-9]+)\.supabase\.co$/.exec(
    new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname,
  )?.[1];
  const database = new URL(process.env.DATABASE_URL!);
  assert.ok(
    project &&
      (database.hostname === `db.${project}.supabase.co` ||
        (database.hostname.endsWith(".pooler.supabase.com") &&
          database.username === `postgres.${project}`)),
    "Runtime database must match the configured Twiggy Supabase project",
  );

  const load = createRequire(__filename);
  const indexModule = load.resolve("../backend/db/dish-index");
  const productionIndex = load(
    indexModule,
  ) as typeof import("../backend/db/dish-index");
  const missingVersion = `fallback-test-${randomUUID()}`;
  const { db, close } = migrationDatabase();
  try {
    const [indexed] = await db
      .select({ id: dishEmbeddings.dish_id })
      .from(dishEmbeddings)
      .where(eq(dishEmbeddings.model_version, productionIndex.indexVersion))
      .limit(1);
    const missing = await db
      .select({ id: dishEmbeddings.dish_id })
      .from(dishEmbeddings)
      .where(eq(dishEmbeddings.model_version, missingVersion))
      .limit(1);
    assert.ok(indexed);
    assert.deepEqual(missing, []);
  } finally {
    await close();
  }

  // Replace the index selector in this test process before loading the handlers.
  load.cache[indexModule]!.exports = {
    ...productionIndex,
    indexVersion: missingVersion,
  };
  const mcp = load("../app/mcp/route") as typeof import("../app/mcp/route");
  const evalToken = load(
    "../app/api/eval/token/route",
  ) as typeof import("../app/api/eval/token/route");
  appendFileSync(auditPath, "missing-index-ready\n");

  const origin = "http://127.0.0.1:3101";
  createServer(async (incoming, outgoing) => {
    try {
      if (incoming.method === "GET" && incoming.url === "/api/health") {
        outgoing.writeHead(200).end();
        return;
      }
      const handler =
        incoming.url === "/mcp"
          ? mcp.POST
          : incoming.url === "/api/eval/token"
            ? evalToken.POST
            : undefined;
      if (!handler || incoming.method !== "POST") {
        outgoing.writeHead(404).end();
        return;
      }
      const body = [];
      for await (const chunk of incoming) body.push(Buffer.from(chunk));
      const request = new Request(new URL(incoming.url!, origin), {
        method: "POST",
        headers: new Headers(incoming.headers as Record<string, string>),
        body: Buffer.concat(body),
      });
      const response = await handler(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    }
  }).listen(3101, "127.0.0.1");
}

start().catch(() => {
  console.error(
    "Fallback harness could not initialize. Check the seeded Gemini index and local configuration.",
  );
  process.exitCode = 1;
});
