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
          "ENTIRE CART total cap in INR, inclusive (NOT per-serving dish price). Null removes the order cap",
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

const updateFields = {
  dish_id: addToCartArgumentsSchema.shape.dish_id,
  replacement_dish_id: addToCartArgumentsSchema.shape.dish_id.describe(
    "Catalogue ID of the replacement. Inherits the source quantity.",
  ),
  quantity: z.int().positive().describe("New absolute number of servings"),
  idempotency_key: addToCartArgumentsSchema.shape.idempotency_key,
  allow_budget_overrun: z
    .literal(true)
    .optional()
    .describe(
      "Explicit approval to exceed the profile default budget for this edit",
    ),
  allow_restaurant_switch: z
    .literal(true)
    .optional()
    .describe(
      "Explicit approval to switch restaurants when swapping the only cart line",
    ),
};

const {
  dish_id,
  replacement_dish_id,
  quantity,
  idempotency_key,
  allow_budget_overrun,
  allow_restaurant_switch,
} = updateFields;

export const updateCartArgumentsSchema = z
  .discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("set_quantity"),
      dish_id,
      quantity,
      idempotency_key,
      allow_budget_overrun,
    }),
    z.strictObject({ action: z.literal("remove"), dish_id, idempotency_key }),
    z.strictObject({
      action: z.literal("swap"),
      dish_id,
      replacement_dish_id,
      idempotency_key,
      allow_budget_overrun,
      allow_restaurant_switch,
    }),
    z.strictObject({ action: z.literal("clear"), idempotency_key }),
  ])
  .refine(
    (args) =>
      args.action !== "swap" || args.dish_id !== args.replacement_dish_id,
    {
      path: ["replacement_dish_id"],
      message: "Choose a different replacement dish",
    },
  );

// Streamable HTTP discovery in the SDK requires a top-level object schema.
export const updateCartToolArgumentsSchema = z
  .strictObject({
    action: z.enum(["set_quantity", "remove", "swap", "clear"]),
    dish_id: dish_id
      .optional()
      .describe("Required for set_quantity, remove and swap"),
    replacement_dish_id: replacement_dish_id
      .optional()
      .describe("Required for swap only"),
    quantity: quantity
      .optional()
      .describe("Absolute servings. Required for set_quantity only"),
    idempotency_key,
    allow_budget_overrun,
    allow_restaurant_switch,
  })
  .superRefine((input, ctx) => {
    const parsed = updateCartArgumentsSchema.safeParse(input);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: "custom",
          path: issue.path,
          message: issue.message,
        });
      }
    }
  });

export type UpdateCartArguments = z.infer<typeof updateCartArgumentsSchema>;
