import { z } from "zod";
import { orderingProfileSchema, requestConstraintsSchema } from "./profile";

export const catalogueCuisines = [
  "Biryani",
  "Chinese",
  "Desserts",
  "Healthy",
  "North Indian",
  "Seafood",
  "South Indian",
  "Street Food",
] as const;

export function validateSpiceBounds(
  value: {
    min_spice?: number;
    max_spice?: number;
    preferred_spice?: number;
  },
  ctx: z.RefinementCtx,
) {
  if (
    value.min_spice !== undefined &&
    value.max_spice !== undefined &&
    value.min_spice > value.max_spice
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["max_spice"],
      message: "max_spice must be greater than or equal to min_spice",
    });
  }
  if (
    value.preferred_spice !== undefined &&
    value.min_spice !== undefined &&
    value.preferred_spice < value.min_spice
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["preferred_spice"],
      message: "preferred_spice must be greater than or equal to min_spice",
    });
  }
  if (
    value.preferred_spice !== undefined &&
    value.max_spice !== undefined &&
    value.preferred_spice > value.max_spice
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["preferred_spice"],
      message: "preferred_spice must be less than or equal to max_spice",
    });
  }
}

export const searchFieldsSchema = requestConstraintsSchema.extend({
  max_total: requestConstraintsSchema.shape.max_total.describe(
    "Explicit PER-SERVING dish price cap in INR (NOT cart total)",
  ),
  max_eta_minutes: requestConstraintsSchema.shape.max_eta_minutes.describe(
    "Maximum estimated delivery time in minutes",
  ),
  diet: requestConstraintsSchema.shape.diet.describe(
    "Eligibility restriction only (stricter or equal to saved profile; nonveg permits all types). Use dish_type to request only one dish category.",
  ),
  dish_type: z
    .enum(["veg", "egg", "nonveg"])
    .optional()
    .describe(
      "Exact dish category requested (veg, egg, or nonveg), intersected with saved diet. Use nonveg for meat or fish only; use diet='jain' for Jain-friendly dishes.",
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
  restaurant_name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe(
      "Required literal restaurant name filter only. Set separately from query when the user names both a dish and a restaurant (e.g. dish in query, venue in restaurant_name).",
    ),
  query: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe(
      "Required literal dish name or keyword filter. Put venue names in restaurant_name when known. Never include preferences, dish type, heat, price or timing.",
    ),
  cuisine: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe(
      `Cuisine filter (catalogue values: ${catalogueCuisines.join(", ")})`,
    ),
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

export const searchArgumentsSchema =
  searchFieldsSchema.superRefine(validateSpiceBounds);

export const dishMatchSchema = z.strictObject({
  id: z.string(),
  restaurant_id: z.string().optional(),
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
          total_matches: z
            .int()
            .nonnegative()
            .optional()
            .describe("Total eligible matching dishes at this restaurant"),
          has_more: z
            .boolean()
            .optional()
            .describe(
              "True when more eligible matching dishes exist than returned in dishes",
            ),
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
  delete filters.restaurant_name;
  delete filters.preference;
  delete filters.cuisine;
  return filters;
}
