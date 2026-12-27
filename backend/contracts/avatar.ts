import catalog from "@winkfold/avatars/catalog";
import type { AvatarId, AvatarPack } from "@winkfold/avatars/core";
import { z } from "zod";

type CatalogEntry = {
  id: AvatarId;
  pack: AvatarPack;
  name: string;
  slug: string;
};

const CATALOG = catalog as ReadonlyArray<CatalogEntry>;
const DEFAULT_PACKS = new Set<AvatarPack>(["doodles", "blocks", "profiles"]);
const DEFAULT_POOL = CATALOG.filter((item) => DEFAULT_PACKS.has(item.pack));

export const AVATAR_PACKS: ReadonlyArray<{ id: AvatarPack; label: string }> = [
  { id: "doodles", label: "Doodles" },
  { id: "blocks", label: "Blocks" },
  { id: "profiles", label: "Profiles" },
  { id: "bloom", label: "Bloom" },
  { id: "stamps", label: "Stamps" },
  { id: "pixels", label: "Pixels" },
  { id: "blots", label: "Blots" },
  { id: "bauhaus", label: "Bauhaus" },
  { id: "planets", label: "Planets" },
];

export const ALL_AVATAR_IDS = new Set<string>(CATALOG.map((item) => item.id));

export const winkfoldAvatarIdSchema = z
  .string()
  .refine((id): id is AvatarId => ALL_AVATAR_IDS.has(id), {
    message: "Invalid avatar ID",
  });

export const avatarPreferenceSchema = z.strictObject({
  avatarId: winkfoldAvatarIdSchema,
  useOauthAvatar: z.boolean(),
});

export type AvatarPreference = z.infer<typeof avatarPreferenceSchema>;

function hashSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function defaultAvatarId(userId: string): AvatarId {
  const seed = userId.trim() || "Winkfold";
  return (DEFAULT_POOL[hashSeed(seed) % DEFAULT_POOL.length] ?? DEFAULT_POOL[0])
    .id;
}

export function normalizeStoredAvatar(
  userId: string,
  row?: { avatarId: string | null; useOauthAvatar: boolean | null } | null,
): AvatarPreference {
  const validId =
    row?.avatarId && ALL_AVATAR_IDS.has(row.avatarId)
      ? (row.avatarId as AvatarId)
      : defaultAvatarId(userId);
  return {
    avatarId: validId,
    useOauthAvatar: row?.useOauthAvatar ?? true,
  };
}

export function extractOAuthAvatarUrl(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  for (const key of ["avatar_url", "picture"] as const) {
    const raw = metadata[key];
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 2048) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:") return parsed.toString();
    } catch {
      continue;
    }
  }
  return null;
}

export function formatAvatarLabel(avatarId: string): string {
  const entry = CATALOG.find((item) => item.id === avatarId);
  if (!entry) return "Winkfold icon";
  const pack =
    AVATAR_PACKS.find((p) => p.id === entry.pack)?.label ?? entry.pack;
  return `${pack} · ${entry.name}`;
}
