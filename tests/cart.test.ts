import assert from "node:assert/strict";
import test from "node:test";
import {
  addToCartArgumentsSchema,
  updateCartArgumentsSchema,
  updateCartToolArgumentsSchema,
} from "../backend/contracts/cart";

test("add_to_cart preserves the basic increment call and rejects invalid quantities and client-owned fields", () => {
  assert.deepEqual(
    addToCartArgumentsSchema.parse({ dish_id: "D0001", quantity: 2 }),
    {
      dish_id: "D0001",
      quantity: 2,
    },
  );
  for (const quantity of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(
      addToCartArgumentsSchema.safeParse({ dish_id: "D0001", quantity })
        .success,
      false,
    );
  }
  for (const extra of [{ user_id: "someone else" }, { unit_price: 1 }]) {
    assert.equal(
      addToCartArgumentsSchema.safeParse({
        dish_id: "D0001",
        quantity: 1,
        ...extra,
      }).success,
      false,
    );
  }
});

test("update_cart validates only the fields each action accepts", () => {
  const dish_id = "D0001";
  const replacement_dish_id = "D0009";
  const valid = [
    { action: "set_quantity", dish_id, quantity: 2 },
    { action: "remove", dish_id },
    { action: "swap", dish_id, replacement_dish_id },
    { action: "clear", idempotency_key: "clear-request" },
  ];
  const invalid = [
    { action: "set_quantity", dish_id },
    { action: "set_quantity", dish_id, quantity: 0 },
    { action: "remove", dish_id, quantity: 1 },
    { action: "swap", dish_id },
    { action: "swap", dish_id, replacement_dish_id: dish_id },
    { action: "clear", user_id: "someone else" },
    { action: "clear", dish_id },
    { action: "remove", dish_id, allow_budget_overrun: true },
  ];
  for (const schema of [
    updateCartArgumentsSchema,
    updateCartToolArgumentsSchema,
  ]) {
    for (const value of valid) assert.ok(schema.safeParse(value).success);
    for (const value of invalid) assert.ok(!schema.safeParse(value).success);
  }
});
