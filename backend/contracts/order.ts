import { z } from "zod";
import { cartSnapshotSchema } from "./gate1";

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
  .superRefine((result, ctx) => {
    const parsed = placeOrderResultSchema.safeParse(result);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: "custom",
          path: issue.path,
          message:
            issue.message ||
            "Fields do not match the place_order status variant",
        });
      }
    }
  });

export const orderLookupSchema = z.strictObject({ order_id: z.uuid() });

export const orderTrackingSchema = z.strictObject({
  order_id: z.uuid(),
  status: z.enum([
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
  ]),
  progress_percent: z.int().min(0).max(100),
  remaining_seconds: z.int().nonnegative(),
  eta_minutes: z.int().nonnegative(),
  expected_delivery_at: z.iso.datetime(),
  cancelled_at: z.iso.datetime().nullable(),
  accelerated: z.boolean(),
  can_cancel: z.boolean(),
});

export const orderHistoryArgumentsSchema = z.strictObject({
  limit: z
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Maximum recent orders to return, default 10"),
});

export const orderHistorySchema = z.strictObject({
  orders: z
    .array(
      z.strictObject({
        order_id: orderLookupSchema.shape.order_id,
        placed_at: z.iso.datetime(),
        restaurant: cartSnapshotSchema.shape.restaurant.unwrap(),
        items: cartSnapshotSchema.shape.items,
        total: placedOrderSchema.shape.total,
        eta_minutes: placedOrderSchema.shape.eta_minutes.optional(),
        cancelled_at: orderTrackingSchema.shape.cancelled_at.optional(),
        status: orderTrackingSchema.shape.status,
      }),
    )
    .max(50),
});

export type OrderTracking = z.infer<typeof orderTrackingSchema>;
