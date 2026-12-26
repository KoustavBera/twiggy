CREATE TABLE "twiggy_private"."order_previews" (
  "confirmation_id" uuid PRIMARY KEY,
  "user_id" uuid NOT NULL REFERENCES "auth"."users" ("id") ON DELETE CASCADE,
  "cart_revision" double precision NOT NULL,
  "total" double precision NOT NULL,
  "stage" integer NOT NULL CHECK ("stage" IN (1, 2)),
  "issued_at" timestamptz NOT NULL,
  "expires_at" timestamptz NOT NULL CHECK ("expires_at" > "issued_at"),
  "consumed_at" timestamptz,
  "revoked_at" timestamptz
);
--> statement-breakpoint
CREATE INDEX "order_previews_owner_idx" ON "twiggy_private"."order_previews" ("user_id", "expires_at");
--> statement-breakpoint
ALTER TABLE "twiggy_private"."order_previews" ENABLE ROW LEVEL SECURITY;
