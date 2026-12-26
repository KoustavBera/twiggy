import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { openDatabase } from "./client";
import type { OrderingProfile } from "../contracts/profile";
import { profilePersistenceChecks } from "./schema";

export function hashProbeCredential(credential: string) {
  return createHash("sha256").update(credential).digest("hex");
}

export async function accessProbeProfile(
  credential: string,
  profile?: OrderingProfile,
) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  const table = profilePersistenceChecks;
  const activeProbe = and(
    eq(table.credentialHash, hashProbeCredential(credential)),
    sql`${table.expiresAt} > now()`,
  );

  try {
    if (profile) {
      const [row] = await db
        .update(table)
        .set({ profile })
        .where(and(activeProbe, isNull(table.profile)))
        .returning({ profile: table.profile });
      return row?.profile;
    }
    const [row] = await db
      .select({ profile: table.profile })
      .from(table)
      .where(activeProbe);
    return row?.profile;
  } finally {
    await close();
  }
}
