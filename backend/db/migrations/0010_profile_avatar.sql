ALTER TABLE "twiggy_private"."profiles"
  ADD COLUMN "avatar_id" text,
  ADD COLUMN "use_oauth_avatar" boolean NOT NULL DEFAULT true;
