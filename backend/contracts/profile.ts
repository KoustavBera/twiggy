import { z } from "zod";
import { evalTokenRequestSchema } from "./gate1";

const preferences = evalTokenRequestSchema.pick({
  diet: true,
  allergens: true,
  city: true,
  budget: true,
}).shape;

const address = z.strictObject({
  label: z.string().trim().min(1).max(500),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const orderingProfileSchema = z.strictObject({
  ...preferences,
  address: address.nullable(),
});

export const storedOrderingProfileSchema = orderingProfileSchema.extend({
  address: address.nullable().default(null),
});

export const evalOrderingProfileSchema = z.object({
  ...preferences,
  address: address.nullable().optional(),
});

export type OrderingProfile = z.input<typeof storedOrderingProfileSchema>;

export const requestConstraintsSchema = z.strictObject({
  diet: orderingProfileSchema.shape.diet.optional(),
  exclude_allergens: orderingProfileSchema.shape.allergens.optional(),
  max_total: z.number().nonnegative().optional(),
  max_eta_minutes: z.int().nonnegative().optional(),
});
