CREATE TABLE "twiggy_private"."profiles" (
  "user_id" uuid PRIMARY KEY REFERENCES "auth"."users" ("id") ON DELETE CASCADE,
  "preferences" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "twiggy_private"."profiles" ENABLE ROW LEVEL SECURITY;
