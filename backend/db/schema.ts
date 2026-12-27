import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  foreignKey,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import type { z } from "zod";
import { embeddingModel } from "../contracts/embedding";
import type { cartSnapshotSchema } from "../contracts/gate1";
import type {
  AddToCartArguments,
  CartConstraints,
  CartSnapshot,
  UpdateCartArguments,
} from "../contracts/cart";
import type { StoredOrderQuote } from "../contracts/preview";
import type { OrderingProfile } from "../contracts/profile";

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
  avatarId: text("avatar_id"),
  useOauthAvatar: boolean("use_oauth_avatar").notNull().default(true),
});

export const carts = privateSchema.table("carts", {
  userId: uuid("user_id").primaryKey(),
  snapshot: jsonb("snapshot")
    .$type<z.infer<typeof cartSnapshotSchema>>()
    .notNull(),
  constraints: jsonb().$type<CartConstraints>().notNull().default({}),
  approvedTotal: bigint("approved_total", { mode: "number" }),
});

// Physical table name kept as cart_add_requests for zero-downtime compatibility.
export const cartMutationRequests = privateSchema.table(
  "cart_add_requests",
  {
    userId: uuid("user_id").notNull(),
    key: text().notNull(),
    args: jsonb().$type<AddToCartArguments | UpdateCartArguments>().notNull(),
    result: jsonb().$type<CartSnapshot>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] })],
);

export const orderPreviews = privateSchema.table(
  "order_previews",
  {
    confirmationId: uuid("confirmation_id").primaryKey(),
    userId: uuid("user_id").notNull(),
    cartRevision: bigint("cart_revision", { mode: "number" }).notNull(),
    total: bigint({ mode: "number" }).notNull(),
    stage: integer().notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    quote: jsonb().$type<StoredOrderQuote>(),
  },
  (table) => [
    index("order_previews_owner_idx").on(table.userId, table.expiresAt),
    check("order_previews_stage_check", sql`${table.stage} IN (1, 2)`),
  ],
);

export const orders = privateSchema.table(
  "orders",
  {
    id: uuid().primaryKey(),
    userId: uuid("user_id").notNull(),
    confirmationId: uuid("confirmation_id")
      .notNull()
      .unique()
      .references(() => orderPreviews.confirmationId),
    quote: jsonb().$type<StoredOrderQuote>().notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    accelerated: boolean().notNull().default(false),
    expectedDeliveryAt: timestamp("expected_delivery_at", {
      withTimezone: true,
    }).notNull(),
  },
  (table) => [index("orders_owner_idx").on(table.userId, table.placedAt)],
);

export const restaurants = privateSchema.table(
  "restaurants",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    city: text().notNull(),
    cuisine: text().notNull(),
    description: text().notNull(),
    lat: doublePrecision().notNull(),
    lng: doublePrecision().notNull(),
    rating: doublePrecision().notNull(),
    open_hours: text().notNull(),
    is_open: boolean().notNull(),
    price_band: integer().notNull(),
  },
  (table) => [index("restaurants_city_idx").on(table.city)],
);

export const dishes = privateSchema.table(
  "dishes",
  {
    id: text().primaryKey(),
    restaurant_id: text()
      .notNull()
      .references(() => restaurants.id),
    name: text().notNull(),
    veg_type: text().notNull(),
    jain_friendly: boolean().notNull(),
    spice_level: integer().notNull(),
    allergens: text().array().notNull(),
    price: integer().notNull(),
    prep_minutes: integer().notNull(),
    rating: doublePrecision().notNull(),
  },
  (table) => [
    index("dishes_restaurant_id_idx").on(table.restaurant_id),
    check(
      "dishes_veg_type_check",
      sql`${table.veg_type} IN ('veg', 'egg', 'nonveg')`,
    ),
    check(
      "dishes_spice_level_check",
      sql`${table.spice_level} BETWEEN 0 AND 5`,
    ),
  ],
);

export const dishEmbeddings = privateSchema.table(
  "dish_embeddings",
  {
    dish_id: text()
      .notNull()
      .references(() => dishes.id, { onDelete: "cascade" }),
    model_version: text().notNull(),
    input_hash: text().notNull(),
    embedding: vector({ dimensions: embeddingModel.dimensions }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.dish_id, table.model_version] })],
);

export const conversations = privateSchema
  .table(
    "conversations",
    {
      userId: uuid("user_id").notNull(),
      id: uuid("id").notNull(),
      title: text("title").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .defaultNow()
        .notNull(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .defaultNow()
        .notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.userId, t.id] }),
      index("conversations_recent").on(t.userId, t.updatedAt.desc()),
    ],
  )
  .enableRLS();

export const chatMessages = privateSchema
  .table(
    "messages",
    {
      id: uuid("id").defaultRandom().primaryKey(),
      userId: uuid("user_id").notNull(),
      conversationId: uuid("conversation_id").notNull(),
      position: bigserial("position", { mode: "bigint" }).notNull(),
      role: text("role", { enum: ["user", "assistant"] }).notNull(),
      content: text("content").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .defaultNow()
        .notNull(),
    },
    (t) => [
      foreignKey({
        columns: [t.userId, t.conversationId],
        foreignColumns: [conversations.userId, conversations.id],
      }).onDelete("cascade"),
      index("messages_thread").on(t.userId, t.conversationId, t.position),
    ],
  )
  .enableRLS();
