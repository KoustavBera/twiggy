import { z } from "zod";
import { orderingProfileSchema, requestConstraintsSchema } from "./profile";

export const searchArgumentsSchema = requestConstraintsSchema.extend({
  max_total: requestConstraintsSchema.shape.max_total.describe(
    "Explicit price cap in INR for one serving",
  ),
  max_eta_minutes: requestConstraintsSchema.shape.max_eta_minutes.describe(
    "Maximum estimated delivery time in minutes",
  ),
  query: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe("Keywords from dish, restaurant or cuisine names"),
  cuisine: z.string().trim().min(1).max(80).optional(),
  min_rating: z
    .number()
    .min(0)
    .max(5)
    .optional()
    .describe("Minimum restaurant rating out of 5"),
  max_spice: z
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Maximum dish spice level"),
  preferred_spice: z
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Preferred spice level for ranking"),
  limit: z
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe("Maximum number of restaurants, default 3"),
});

export const dishMatchSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  price: z.int().nonnegative().describe("Price per serving in INR"),
  eta_minutes: z
    .int()
    .nonnegative()
    .describe("Estimated delivery time in minutes"),
  spice_level: z.int().min(0).max(5),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  allergens: orderingProfileSchema.shape.allergens.describe(
    "Catalogue-listed allergen tags",
  ),
});

export const searchResultsSchema = z.strictObject({
  restaurants: z
    .array(
      z.strictObject({
        id: z.string(),
        name: z.string(),
        cuisine: z.string(),
        city: z.string(),
        rating: z.number().min(0).max(5),
        dishes: z.array(dishMatchSchema).min(1).max(3),
      }),
    )
    .max(10),
});

export type SearchArguments = z.input<typeof searchArgumentsSchema>;
