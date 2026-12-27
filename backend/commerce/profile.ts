import { eq } from "drizzle-orm";
import {
  avatarPreferenceSchema,
  defaultAvatarId,
  normalizeStoredAvatar,
  type AvatarPreference,
} from "../contracts/avatar";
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

export async function readProfileWithAvatar(userId: string) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    const [row] = await db
      .select({
        preferences: profiles.preferences,
        avatarId: profiles.avatarId,
        useOauthAvatar: profiles.useOauthAvatar,
      })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    return {
      profile: row ? storedOrderingProfileSchema.parse(row.preferences) : null,
      avatar: normalizeStoredAvatar(userId, row),
    };
  } finally {
    await close();
  }
}

export async function saveOrderingProfile(
  userId: string,
  profile: OrderingProfile,
  avatar?: AvatarPreference,
) {
  const preferences = storedOrderingProfileSchema.parse(profile);
  const parsedAvatar = avatar ? avatarPreferenceSchema.parse(avatar) : null;
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    await db
      .insert(profiles)
      .values({
        userId,
        preferences,
        avatarId: parsedAvatar?.avatarId ?? defaultAvatarId(userId),
        ...(parsedAvatar
          ? { useOauthAvatar: parsedAvatar.useOauthAvatar }
          : {}),
      })
      .onConflictDoUpdate({
        target: profiles.userId,
        set: parsedAvatar
          ? {
              preferences,
              avatarId: parsedAvatar.avatarId,
              useOauthAvatar: parsedAvatar.useOauthAvatar,
            }
          : { preferences },
      });
    return preferences;
  } finally {
    await close();
  }
}

export async function saveProfileAvatar(
  userId: string,
  avatar: AvatarPreference,
) {
  const parsed = avatarPreferenceSchema.parse(avatar);
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    const [row] = await db
      .update(profiles)
      .set({
        avatarId: parsed.avatarId,
        useOauthAvatar: parsed.useOauthAvatar,
      })
      .where(eq(profiles.userId, userId))
      .returning({
        avatarId: profiles.avatarId,
        useOauthAvatar: profiles.useOauthAvatar,
      });
    return row ? normalizeStoredAvatar(userId, row) : null;
  } finally {
    await close();
  }
}
