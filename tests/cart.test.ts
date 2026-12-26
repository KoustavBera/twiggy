import assert from "node:assert/strict";
import test from "node:test";
import { addToCartArgumentsSchema } from "../backend/contracts/cart";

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
