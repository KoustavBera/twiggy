import { z } from "zod";
import { cartSnapshotSchema } from "./gate1";
import { orderingProfileSchema } from "./profile";

export const previewOrderArgumentsSchema = z.strictObject({});

const orderQuoteSchema = cartSnapshotSchema
  .omit({ warnings: true, can_checkout: true })
  .extend({
    restaurant: cartSnapshotSchema.shape.restaurant.unwrap(),
    items: cartSnapshotSchema.shape.items.min(1),
    eta_minutes: cartSnapshotSchema.shape.eta_minutes.unwrap(),
    delivery_address_summary: z.string().min(1),
  });

export const storedOrderQuoteSchema = z.strictObject({
  order: orderQuoteSchema,
  destination: orderingProfileSchema.pick({ address: true, city: true }),
});

export const orderPreviewDisplaySchema = orderQuoteSchema.extend({
  expires_at: z.iso.datetime(),
  double_confirmation_required: z.boolean(),
});

export const orderPreviewSchema = orderPreviewDisplaySchema.extend({
  confirmation_id: z.uuid(),
});

export type OrderPreviewDisplay = z.infer<typeof orderPreviewDisplaySchema>;

export type StoredOrderQuote = z.infer<typeof storedOrderQuoteSchema>;
