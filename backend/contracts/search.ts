import { z } from "zod";
import { orderingProfileSchema, requestConstraintsSchema } from "./profile";

export const searchArgumentsSchema = requestConstraintsSchema.extend({
  max_total: requestConstraintsSchema.shape.max_total.describe(
    "Explicit price cap in INR for one serving",
  ),
  max_eta_minutes: requestConstraintsSchema.shape.max_eta_minutes.describe(
    "Maximum estimated delivery time in minutes",
  ),
  diet: requestConstraintsSchema.shape.diet.describe(
    "Eligibility restriction only. nonveg permits all types. Use dish_type to request only one type.",
  ),
  dish_type: z
    .enum(["veg", "egg", "nonveg"])
    .optional()
    .describe(
      "Exact dish type requested, intersected with saved diet. Use nonveg for meat or fish only.",
    ),
  min_spice: z
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Inclusive minimum heat on a 0 to 5 scale. Use 4 for high heat."),
  sort_by: z
    .enum(["price", "eta"])
    .optional()
    .describe(
      "Lowest price or fastest delivery first, without imposing an arbitrary cap",
    ),
  preference: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe(
      "Optional soft food description for semantic ranking only, never a verified attribute. Omit when structured fields express the request.",
    ),
  query: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe(
      "Required literal name keywords only. Omit for filter-only searches. Never include preferences, dish type, heat, price or timing.",
    ),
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

export const changesSchema = z
  .strictObject({
    max_total: z.int().nonnegative().optional(),
    max_eta_minutes: z.int().nonnegative().optional(),
  })
  .refine(
    (value) =>
      value.max_total !== undefined || value.max_eta_minutes !== undefined,
  );
export const searchResultsSchema = z
  .strictObject({
    required_changes: changesSchema
      .optional()
      .describe(
        "Only for empty results. Example limits for a new search, never approved or applied.",
      ),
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
  })
  .refine(
    ({ restaurants, required_changes }) =>
      !required_changes || restaurants.length === 0,
    { message: "Proposed changes require an empty result" },
  );

export type SearchArguments = z.input<typeof searchArgumentsSchema>;

// Only display bounded, typed values in the browser trace. Free text can
// contain personal data copied from the conversation.
export function searchTrace(input: unknown) {
  const parsed = searchArgumentsSchema.safeParse(input);
  if (!parsed.success) return;
  const filters = { ...parsed.data };
  delete filters.query;
  delete filters.preference;
  delete filters.cuisine;
  return filters;
}
