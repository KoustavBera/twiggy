import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { migrationDatabase } from "../backend/db/migration-target";
import { hashProbeCredential } from "../backend/db/profile-persistence";
import { profilePersistenceChecks } from "../backend/db/schema";

async function verify(baseUrl: string) {
  const endpoint = new URL("/api/internal/profile-persistence", baseUrl);
  if (
    endpoint.protocol !== "https:" &&
    !(endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1")
  ) {
    throw new Error("An HTTPS deployment URL is required");
  }
  const credential = randomBytes(32).toString("hex");
  const credentialHash = hashProbeCredential(credential);
  const table = profilePersistenceChecks;
  const { db, close } = migrationDatabase();
  const request = (method: string, profile?: object, token = credential) =>
    fetch(endpoint, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: profile ? JSON.stringify(profile) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });

  try {
    const unauthenticated = await fetch(endpoint, {
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(unauthenticated.status, 401, "missing credential");
    await db.insert(table).values({
      credentialHash,
      expiresAt: new Date(Date.now() + 5 * 60_000),
    });
    try {
      const wrongCredential = await request("GET", undefined, "0".repeat(64));
      assert.equal(wrongCredential.status, 404, "unknown credential");
      const profile = {
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 500,
      };
      const written = await request("POST", profile);
      assert.equal(written.status, 201, "profile write");
      const read = await request("GET");
      assert.equal(read.status, 200, "profile read");
      assert.deepEqual(await read.json(), { profile }, "persisted profile");
      const replay = await request("POST", { ...profile, budget: 1 });
      assert.equal(replay.status, 404, "duplicate write");
      const reread = await request("GET");
      assert.equal(reread.status, 200, "profile read after duplicate write");
      assert.deepEqual(await reread.json(), { profile }, "unchanged profile");
      console.log(
        "Verified profile persistence across separate requests and database connections.",
      );
    } finally {
      await db.delete(table).where(eq(table.credentialHash, credentialHash));
    }
  } finally {
    await close();
  }
}

async function main() {
  const [action, baseUrl] = process.argv.slice(2);
  if (action === "verify" && baseUrl) {
    await verify(baseUrl);
    return;
  }
  if (action !== "migrate") {
    throw new Error("Use migrate or verify <deployment-url>");
  }
  const { db, close } = migrationDatabase();
  try {
    await migrate(db, {
      migrationsFolder: "backend/db/migrations",
      migrationsSchema: "twiggy_private",
    });
    console.log("Applied Twiggy database migrations.");
  } finally {
    await close();
  }
}

main().catch((error: unknown) => {
  // Driver errors can include query parameters and connection details.
  if (error instanceof assert.AssertionError) {
    console.error(`Persistence check failed: ${error.message}`);
  } else {
    const cause = error instanceof Error && error.cause ? error.cause : error;
    const code =
      cause && typeof cause === "object" && "code" in cause
        ? cause.code
        : undefined;
    const safeCode =
      typeof code === "string" && /^[A-Z0-9_]{2,25}$/.test(code)
        ? ` (${code})`
        : "";
    console.error(
      `Database operation failed${safeCode}. Check the project's connection settings and reachability.`,
    );
  }
  process.exitCode = 1;
});
