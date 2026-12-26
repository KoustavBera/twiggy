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
