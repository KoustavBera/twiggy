import { and, desc, eq } from "drizzle-orm";
import { orderHistorySchema, orderTrackingSchema } from "../contracts/order";
import { openDatabase } from "../db/client";
import { orders } from "../db/schema";
import { CartError } from "./cart";

export function deliverySchedule(
  placedAt: Date,
  etaMinutes: number,
  env: NodeJS.ProcessEnv,
) {
  const mode = env.ORDER_SIMULATION_MODE ?? "normal";
  if (mode !== "demo" && mode !== "normal")
    throw new Error("Invalid ORDER_SIMULATION_MODE");
  const accelerated = mode === "demo";
  const seconds = accelerated
    ? Number(env.DEMO_DELIVERY_SECONDS ?? 90)
    : etaMinutes * 60;
  if (
    accelerated &&
    (!Number.isInteger(seconds) || seconds < 60 || seconds > 90)
  ) {
    throw new Error("Invalid DEMO_DELIVERY_SECONDS");
  }
  return {
    accelerated,
    expectedDeliveryAt: new Date(placedAt.getTime() + seconds * 1000),
  };
}

export function orderProgress(order: typeof orders.$inferSelect, now: Date) {
  const elapsedAt = order.cancelledAt ?? now;
  const duration =
    order.expectedDeliveryAt.getTime() - order.placedAt.getTime();
  const elapsed = elapsedAt.getTime() - order.placedAt.getTime();
  const percentage = Math.min(
    100,
    Math.max(0, duration > 0 ? (elapsed * 100) / duration : 100),
  );
  const status = order.cancelledAt
    ? "CANCELLED"
    : percentage >= 100
      ? "DELIVERED"
      : percentage >= 70
        ? "OUT_FOR_DELIVERY"
        : percentage >= 15
          ? "PREPARING"
          : percentage >= 5
            ? "ACCEPTED"
            : "PLACED";
  return orderTrackingSchema.parse({
    order_id: order.id,
    status,
    progress_percent: Math.floor(percentage),
    remaining_seconds: order.cancelledAt
      ? 0
      : Math.max(
          0,
          Math.ceil(
            (order.expectedDeliveryAt.getTime() - now.getTime()) / 1000,
          ),
        ),
    eta_minutes: order.quote.order.eta_minutes,
    expected_delivery_at: order.expectedDeliveryAt.toISOString(),
    cancelled_at: order.cancelledAt?.toISOString() ?? null,
    accelerated: order.accelerated,
    can_cancel: status === "PLACED" || status === "ACCEPTED",
  });
}

export async function readOrderStatus(
  userId: string,
  orderId: string,
  cancel = false,
) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  const owned = and(eq(orders.id, orderId), eq(orders.userId, userId));
  try {
    return await db.transaction(async (tx) => {
      const query = tx.select().from(orders).where(owned);
      const [order] = await (cancel ? query.for("update") : query);
      if (!order) throw new CartError("order_not_found");
      const now = new Date();
      const current = orderProgress(order, now);
      if (!cancel || current.status === "CANCELLED" || !current.can_cancel)
        return current;
      await tx.update(orders).set({ cancelledAt: now }).where(owned);
      return orderProgress({ ...order, cancelledAt: now }, now);
    });
  } finally {
    await close();
  }
}

export async function readOrderHistory(userId: string, limit: number) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    const recent = await db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.placedAt), desc(orders.id))
      .limit(limit);
    const now = new Date();
    return orderHistorySchema.parse({
      orders: recent.map((order) => ({
        order_id: order.id,
        placed_at: order.placedAt.toISOString(),
        restaurant: order.quote.order.restaurant,
        items: order.quote.order.items,
        total: order.quote.order.total,
        eta_minutes: order.quote.order.eta_minutes,
        cancelled_at: order.cancelledAt?.toISOString() ?? null,
        status: orderProgress(order, now).status,
      })),
    });
  } finally {
    await close();
  }
}
