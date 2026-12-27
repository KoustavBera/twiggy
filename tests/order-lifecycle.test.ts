import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  deliverySchedule,
  orderProgress,
} from "../backend/commerce/order-lifecycle";
import type { orders } from "../backend/db/schema";

test("cancellation closes exactly at 15% of the persisted timeline", () => {
  const placedAt = new Date("2026-12-27T00:00:00Z");
  const order = {
    id: randomUUID(),
    placedAt,
    cancelledAt: null,
    quote: { order: { eta_minutes: 20 } },
    ...deliverySchedule(placedAt, 20, {
      NODE_ENV: "test",
      ORDER_SIMULATION_MODE: "normal",
    }),
  } as typeof orders.$inferSelect;
  assert.equal(order.accelerated, false);
  assert.equal(
    order.expectedDeliveryAt.getTime() - placedAt.getTime(),
    1_200_000,
  );
  const boundary = placedAt.getTime() + 180_000;
  assert.equal(orderProgress(order, new Date(boundary - 1)).can_cancel, true);
  assert.equal(orderProgress(order, new Date(boundary)).status, "PREPARING");
  assert.equal(orderProgress(order, new Date(boundary)).can_cancel, false);
});
