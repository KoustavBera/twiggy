ALTER TABLE "twiggy_private"."carts"
  ADD COLUMN "constraints" jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN "approved_total" double precision;
--> statement-breakpoint
CREATE TABLE "twiggy_private"."cart_add_requests" (
  "user_id" uuid NOT NULL REFERENCES "auth"."users" ("id") ON DELETE CASCADE,
  "key" text NOT NULL,
  "args" jsonb NOT NULL,
  "result" jsonb NOT NULL,
  PRIMARY KEY ("user_id", "key")
);
--> statement-breakpoint
ALTER TABLE "twiggy_private"."cart_add_requests" ENABLE ROW LEVEL SECURITY;
