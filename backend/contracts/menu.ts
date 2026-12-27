import { z } from "zod";
import {
  changesSchema,
  dishMatchSchema,
  searchFieldsSchema,
  validateSpiceBounds,
} from "./search";

export const menuArgumentsSchema = searchFieldsSchema
  .omit({
    limit: true,
    cuisine: true,
    min_rating: true,
    restaurant_name: true,
  })
  .extend({
    reference_dish_id: z
      .string()
      .regex(/^D[0-9]{4}$/)
      .optional()
      .describe(
        "Find eligible substitutes for this dish in this restaurant without editing the cart.",
      ),
    milder: z
      .boolean()
      .optional()
      .describe("Require strictly lower spice than reference_dish_id."),
    restaurant_id: z
      .string()
      .regex(/^R\d{3}$/)
      .describe("Original catalogue restaurant ID such as R001"),
  })
  .superRefine(validateSpiceBounds);

export const exclusionReasonSchema = z.enum([
  "city_mismatch",
  "restaurant_closed",
  "diet_incompatible",
  "allergen_excluded",
  "budget_cap",
  "eta_limit",
]);

const restaurantSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number().min(0).max(5),
  is_open: z.boolean(),
});

const eligibleDish = dishMatchSchema.extend({
  eligible: z.literal(true),
  exclusion_reasons: z.tuple([]),
});
const excludedDish = dishMatchSchema.extend({
  eligible: z.literal(false),
  exclusion_reasons: exclusionReasonSchema.array().min(1),
});

export const menuResultsSchema = z
  .strictObject({
    required_changes: changesSchema.optional(),
    mode: z.enum(["browse", "targeted"]),
    restaurant: restaurantSchema,
    dishes: z.array(
      z.discriminatedUnion("eligible", [eligibleDish, excludedDish]),
    ),
  })
  .refine(
    ({ mode, dishes, required_changes }) =>
      !required_changes || (mode === "targeted" && !dishes.length),
    { message: "Proposed changes require an empty targeted menu" },
  )
  .refine(
    ({ mode, dishes }) =>
      mode === "browse" || dishes.every((dish) => dish.eligible),
    {
      message: "Targeted menus must contain only eligible dishes",
      path: ["dishes"],
    },
  );
