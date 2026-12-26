import { z } from "zod";

export const placeOrderArgumentsSchema = z.strictObject({
  confirmation_id: z
    .uuid()
    .describe(
      "Single-use ID from preview_order. Send only after the user explicitly approves that preview.",
    ),
});

export const placedOrderSchema = z.strictObject({
  order_id: z.uuid(),
  status: z.literal("PLACED"),
  total: z.int().nonnegative().describe("Order total in INR"),
  eta_minutes: z.int().nonnegative().describe("Estimated minutes to delivery"),
  can_cancel: z.boolean(),
});

export type PlaceOrderArguments = z.infer<typeof placeOrderArgumentsSchema>;
export type PlacedOrder = z.infer<typeof placedOrderSchema>;

export const additionalApprovalSchema = z.strictObject({
  status: z.literal("additional_confirmation_required"),
  confirmation_id: z.uuid(),
  total: placedOrderSchema.shape.total,
  expires_at: z.iso.datetime(),
});

export const placeOrderResultSchema = z.discriminatedUnion("status", [
  placedOrderSchema,
  additionalApprovalSchema,
]);

// The MCP SDK advertises output schemas rooted in an object.
export const placeOrderOutputSchema = z
  .strictObject({
    status: z.enum(["PLACED", "additional_confirmation_required"]),
    total: placedOrderSchema.shape.total,
    order_id: placedOrderSchema.shape.order_id.optional(),
    eta_minutes: placedOrderSchema.shape.eta_minutes.optional(),
    can_cancel: placedOrderSchema.shape.can_cancel.optional(),
    confirmation_id: additionalApprovalSchema.shape.confirmation_id.optional(),
    expires_at: additionalApprovalSchema.shape.expires_at.optional(),
  })
  .refine((result) => placeOrderResultSchema.safeParse(result).success);
