ALTER TABLE "twiggy_private"."carts"
  ALTER COLUMN "approved_total" TYPE bigint USING "approved_total"::bigint;
--> statement-breakpoint
ALTER TABLE "twiggy_private"."order_previews"
  ALTER COLUMN "cart_revision" TYPE bigint USING "cart_revision"::bigint,
  ALTER COLUMN "total" TYPE bigint USING "total"::bigint;
--> statement-breakpoint
ALTER TABLE "twiggy_private"."order_previews"
  ADD CONSTRAINT "order_previews_stage_check" CHECK ("stage" IN (1, 2));
--> statement-breakpoint
ALTER TABLE "twiggy_private"."dishes"
  ADD CONSTRAINT "dishes_veg_type_check" CHECK ("veg_type" IN ('veg', 'egg', 'nonveg')),
  ADD CONSTRAINT "dishes_spice_level_check" CHECK ("spice_level" BETWEEN 0 AND 5);
