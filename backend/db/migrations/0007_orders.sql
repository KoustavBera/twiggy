ALTER TABLE "twiggy_private"."order_previews"
  ADD COLUMN "quote" jsonb;
--> statement-breakpoint
CREATE TABLE "twiggy_private"."orders" (
  "id" uuid PRIMARY KEY,
  "user_id" uuid NOT NULL REFERENCES "auth"."users" ("id") ON DELETE CASCADE,
  "confirmation_id" uuid NOT NULL UNIQUE REFERENCES "twiggy_private"."order_previews" ("confirmation_id"),
  "quote" jsonb NOT NULL,
  "placed_at" timestamptz NOT NULL,
  "expected_delivery_at" timestamptz NOT NULL CHECK ("expected_delivery_at" >= "placed_at")
);
--> statement-breakpoint
CREATE INDEX "orders_owner_idx" ON "twiggy_private"."orders" ("user_id", "placed_at");
--> statement-breakpoint
ALTER TABLE "twiggy_private"."orders" ENABLE ROW LEVEL SECURITY;
