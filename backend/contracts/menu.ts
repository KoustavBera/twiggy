import { z } from "zod";
import { dishMatchSchema, searchArgumentsSchema } from "./search";

export const menuArgumentsSchema = searchArgumentsSchema
  .omit({ limit: true })
  .extend({
    restaurant_id: z
      .string()
      .regex(/^R\d{3}$/)
      .describe("Original catalogue restaurant ID such as R001"),
  });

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
    mode: z.enum(["browse", "targeted"]),
    restaurant: restaurantSchema,
    dishes: z.array(
      z.discriminatedUnion("eligible", [eligibleDish, excludedDish]),
    ),
  })
  .refine(
    ({ mode, dishes }) =>
      mode === "browse" || dishes.every((dish) => dish.eligible),
    {
      message: "Targeted menus must contain only eligible dishes",
      path: ["dishes"],
    },
  );
