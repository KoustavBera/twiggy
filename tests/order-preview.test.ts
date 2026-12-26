import assert from "node:assert/strict";
import test from "node:test";
import { previewExpiry } from "../backend/commerce/preview";
import { orderPreviewSchema } from "../backend/contracts/preview";

test("the default preview lifetime is 300 seconds and accepts a configured override", () => {
  const now = new Date("2026-12-27T10:00:00Z");
  assert.equal(previewExpiry(now).toISOString(), "2026-12-27T10:05:00.000Z");
  assert.equal(
    previewExpiry(now, "30").toISOString(),
    "2026-12-27T10:00:30.000Z",
  );
  assert.throws(() => previewExpiry(now, "0"));
});

test("preview responses reject a non-UUID confirmation", () => {
  assert.equal(
    orderPreviewSchema.safeParse({
      restaurant: { id: "R001", name: "Restaurant" },
      items: [{ dish_id: "D0001", name: "Dish", unit_price: 300, quantity: 1 }],
      total: 300,
      eta_minutes: 20,
      revision: 1,
      delivery_address_summary: "Bengaluru",
      expires_at: "2026-12-27T10:05:00.000Z",
      double_confirmation_required: false,
      confirmation_id: "bad",
    }).success,
    false,
  );
});
