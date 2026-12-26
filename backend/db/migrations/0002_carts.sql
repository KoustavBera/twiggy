CREATE TABLE "twiggy_private"."carts" (
  "user_id" uuid PRIMARY KEY REFERENCES "auth"."users" ("id") ON DELETE CASCADE,
  "snapshot" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "twiggy_private"."carts" ENABLE ROW LEVEL SECURITY;
