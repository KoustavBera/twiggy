CREATE SCHEMA IF NOT EXISTS "twiggy_private";
--> statement-breakpoint
CREATE TABLE "twiggy_private"."profile_persistence_checks" (
  "credential_hash" text PRIMARY KEY,
  "expires_at" timestamptz NOT NULL,
  "profile" jsonb
);
--> statement-breakpoint
ALTER TABLE "twiggy_private"."profile_persistence_checks" ENABLE ROW LEVEL SECURITY;
