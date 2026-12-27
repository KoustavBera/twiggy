ALTER TABLE "twiggy_private"."orders"
  ADD COLUMN "cancelled_at" timestamptz,
  ADD COLUMN "accelerated" boolean NOT NULL DEFAULT false;
