import { deliverySchedule } from "./order-lifecycle";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { emptyCart } from "../contracts/gate1";
import {
  additionalApprovalSchema,
  placedOrderSchema,
  type PlaceOrderArguments,
} from "../contracts/order";
import { openDatabase } from "../db/client";
import { carts, orderPreviews, orders } from "../db/schema";
import {
  CartError,
  lockCartRow,
  recheckCartForCheckout,
  revokeActivePreviews,
} from "./cart";
import { activePreviewsAt } from "./confirmation";
import { highValueThresholdInr, quoteForCheckout } from "./preview";

export async function placeOrder(
  userId: string,
  { confirmation_id }: PlaceOrderArguments,
) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    return await db.transaction(async (tx) => {
      // Match cart mutations' lock order before accessing the confirmation.
      const locked = await lockCartRow(tx, userId);
      const ownedConfirmation = and(
        eq(orderPreviews.confirmationId, confirmation_id),
        eq(orderPreviews.userId, userId),
      );
      const [preview] = await tx
        .select()
        .from(orderPreviews)
        .where(ownedConfirmation)
        .for("update");
      if (!preview || (preview.stage !== 1 && preview.stage !== 2))
        throw new CartError("confirmation_invalid");
      if (preview.consumedAt) throw new CartError("confirmation_used");
      const now = new Date();
      if (preview.expiresAt <= now) throw new CartError("confirmation_expired");
      if (preview.issuedAt > now) throw new CartError("confirmation_invalid");
      if (
        preview.revokedAt ||
        preview.cartRevision !== locked?.snapshot.revision ||
        !preview.quote
      ) {
        throw new CartError("confirmation_changed");
      }

      const { cart, profile } = await recheckCartForCheckout(
        tx,
        userId,
        locked,
      );
      const quote = quoteForCheckout(cart, profile);
      if (
        cart.total !== preview.total ||
        !isDeepStrictEqual(preview.quote, quote)
      ) {
        throw new CartError("confirmation_changed");
      }

      const placedAt = new Date();
      const [consumed] = await tx
        .update(orderPreviews)
        .set({ consumedAt: placedAt })
        .where(and(ownedConfirmation, activePreviewsAt(userId, placedAt)))
        .returning({ stage: orderPreviews.stage });
      if (!consumed) throw new CartError("confirmation_expired");

      const highValue = cart.total > highValueThresholdInr;
      if (preview.stage === 2 && !highValue)
        throw new CartError("confirmation_invalid");
      if (preview.stage === 1 && highValue) {
        const pending = additionalApprovalSchema.parse({
          status: "additional_confirmation_required",
          confirmation_id: randomUUID(),
          total: cart.total,
          expires_at: preview.expiresAt.toISOString(),
        });
        await revokeActivePreviews(tx, userId, placedAt);
        await tx.insert(orderPreviews).values({
          confirmationId: pending.confirmation_id,
          userId,
          cartRevision: cart.revision,
          total: cart.total,
          stage: 2,
          issuedAt: placedAt,
          expiresAt: preview.expiresAt,
          quote,
        });
        return pending;
      }

      const receipt = placedOrderSchema.parse({
        order_id: randomUUID(),
        status: "PLACED",
        total: quote.order.total,
        eta_minutes: quote.order.eta_minutes,
        can_cancel: true,
      });
      await tx.insert(orders).values({
        id: receipt.order_id,
        userId,
        confirmationId: confirmation_id,
        quote,
        placedAt,
        ...deliverySchedule(placedAt, receipt.eta_minutes, process.env),
      });
      await tx
        .update(carts)
        .set({
          snapshot: { ...emptyCart, revision: cart.revision + 1 },
          constraints: {},
          approvedTotal: null,
        })
        .where(eq(carts.userId, userId));
      await revokeActivePreviews(tx, userId, placedAt);
      return receipt;
    });
  } finally {
    await close();
  }
}
