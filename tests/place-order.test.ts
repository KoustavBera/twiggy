import assert from "node:assert/strict";
import test from "node:test";
import {
  placeOrderArgumentsSchema,
  placedOrderSchema,
} from "../backend/contracts/order";

test("place_order requires exactly one UUID confirmation argument", () => {
  const confirmation_id = "f8dd7fd0-b7b0-4afe-8df0-3ab72488520a";
  assert.deepEqual(placeOrderArgumentsSchema.parse({ confirmation_id }), {
    confirmation_id,
  });
  for (const input of [
    {},
    { confirmation_id: "invalid" },
    { confirmation_id, user_id: "other" },
    { confirmation_id, total: 1 },
  ]) {
    assert.equal(placeOrderArgumentsSchema.safeParse(input).success, false);
  }
});

test("the placement receipt contains no confirmation ID", () => {
  const receipt = {
    order_id: "f8dd7fd0-b7b0-4afe-8df0-3ab72488520a",
    status: "PLACED",
    total: 2000,
    eta_minutes: 18,
    can_cancel: true,
  };
  assert.deepEqual(placedOrderSchema.parse(receipt), receipt);
  assert.equal(
    placedOrderSchema.safeParse({
      ...receipt,
      confirmation_id: receipt.order_id,
    }).success,
    false,
  );
});
