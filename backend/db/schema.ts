import { jsonb, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { z } from "zod";
import type {
  cartSnapshotSchema,
  evalTokenRequestSchema,
} from "../contracts/gate1";

export type OrderingProfile = Pick<
  z.infer<typeof evalTokenRequestSchema>,
  "diet" | "allergens" | "city" | "budget"
>;

const privateSchema = pgSchema("twiggy_private");

export const profilePersistenceChecks = privateSchema.table(
  "profile_persistence_checks",
  {
    credentialHash: text("credential_hash").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    profile: jsonb("profile").$type<OrderingProfile>(),
  },
);

export const profiles = privateSchema.table("profiles", {
  userId: uuid("user_id").primaryKey(),
  preferences: jsonb("preferences").$type<OrderingProfile>().notNull(),
});

export const carts = privateSchema.table("carts", {
  userId: uuid("user_id").primaryKey(),
  snapshot: jsonb("snapshot")
    .$type<z.infer<typeof cartSnapshotSchema>>()
    .notNull(),
});
