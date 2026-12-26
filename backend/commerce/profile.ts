import { eq } from "drizzle-orm";
import {
  storedOrderingProfileSchema,
  type OrderingProfile,
} from "../contracts/profile";
import { openDatabase } from "../db/client";
import { profiles } from "../db/schema";

export async function readOrderingProfile(
  userId: string,
  connection?: ReturnType<typeof openDatabase>,
) {
  const { db, close } = connection ?? openDatabase(process.env.DATABASE_URL);
  try {
    const [row] = await db
      .select({ preferences: profiles.preferences })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    return row ? storedOrderingProfileSchema.parse(row.preferences) : null;
  } finally {
    if (!connection) await close();
  }
}

export async function saveOrderingProfile(
  userId: string,
  profile: OrderingProfile,
) {
  const preferences = storedOrderingProfileSchema.parse(profile);
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    await db
      .insert(profiles)
      .values({ userId, preferences })
      .onConflictDoUpdate({
        target: profiles.userId,
        set: { preferences },
      });
    return preferences;
  } finally {
    await close();
  }
}
