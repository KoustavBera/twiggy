import { z } from "zod";
import { cartSnapshotSchema } from "./gate1";
import { requestConstraintsSchema } from "./profile";

export const addToCartArgumentsSchema = z.strictObject({
  dish_id: z
    .string()
    .regex(/^D\d{4}$/)
    .describe("Original catalogue dish ID"),
  quantity: z.int().positive().describe("Number of servings to add"),
  idempotency_key: z.string().trim().min(1).max(128).optional(),
  allow_restaurant_switch: z
    .literal(true)
    .optional()
    .describe(
      "Explicit approval to replace the current cart with this restaurant's dish",
    ),
  allow_budget_overrun: z
    .literal(true)
    .optional()
    .describe(
      "Explicit approval to exceed the saved default budget for this add",
    ),
  constraints: requestConstraintsSchema
    .extend({
      max_total: requestConstraintsSchema.shape.max_total
        .unwrap()
        .nullable()
        .optional()
        .describe(
          "Order total cap in INR, inclusive. Null removes the order cap",
        ),
      max_eta_minutes: requestConstraintsSchema.shape.max_eta_minutes
        .unwrap()
        .nullable()
        .optional()
        .describe(
          "Order ETA cap in minutes, inclusive. Null removes the order cap",
        ),
    })
    .optional()
    .describe("Restrictions for this order only, kept with the active cart"),
});

export type AddToCartArguments = z.infer<typeof addToCartArgumentsSchema>;
export type CartSnapshot = z.infer<typeof cartSnapshotSchema>;
export type CartConstraints = z.infer<typeof requestConstraintsSchema>;
