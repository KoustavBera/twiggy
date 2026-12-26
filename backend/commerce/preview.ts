import { randomUUID } from "node:crypto";
import {
  orderPreviewSchema,
  storedOrderQuoteSchema,
} from "../contracts/preview";
import type { CartSnapshot } from "../contracts/cart";
import type { OrderingProfile } from "../contracts/profile";
import { openDatabase } from "../db/client";
import { orderPreviews } from "../db/schema";
import { lockCartRow, recheckCartForCheckout } from "./cart";

export function previewExpiry(issuedAt: Date, ttlSeconds?: string) {
  const ttl = ttlSeconds === undefined ? 300 : Number(ttlSeconds);
  const expiry = new Date(issuedAt.getTime() + ttl * 1000);
  if (
    !Number.isSafeInteger(ttl) ||
    ttl <= 0 ||
    !Number.isFinite(expiry.getTime())
  ) {
    throw new Error("Invalid PREVIEW_TTL_SECONDS setting");
  }
  return expiry;
}

export const highValueThresholdInr = 2000;

export function quoteForCheckout(cart: CartSnapshot, profile: OrderingProfile) {
  const address = profile.address ?? null;
  return storedOrderQuoteSchema.parse({
    order: {
      restaurant: cart.restaurant,
      items: cart.items,
      total: cart.total,
      eta_minutes: cart.eta_minutes,
      revision: cart.revision,
      delivery_address_summary:
        address?.label ?? `${profile.city} (city-only profile)`,
    },
    destination: { city: profile.city, address },
  });
}

export async function previewOrder(userId: string) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    return await db.transaction(async (tx) => {
      const locked = await lockCartRow(tx, userId);
      const { cart, profile } = await recheckCartForCheckout(
        tx,
        userId,
        locked,
      );
      const quote = quoteForCheckout(cart, profile);
      const issuedAt = new Date();
      const expiresAt = previewExpiry(
        issuedAt,
        process.env.PREVIEW_TTL_SECONDS,
      );
      const preview = orderPreviewSchema.parse({
        confirmation_id: randomUUID(),
        ...quote.order,
        expires_at: expiresAt.toISOString(),
        double_confirmation_required: cart.total > highValueThresholdInr,
      });
      await tx.insert(orderPreviews).values({
        confirmationId: preview.confirmation_id,
        userId,
        cartRevision: preview.revision,
        total: preview.total,
        stage: 1,
        issuedAt,
        expiresAt,
        quote,
      });
      return preview;
    });
  } finally {
    await close();
  }
}
