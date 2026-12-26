import assert from "node:assert/strict";
import test from "node:test";
import { cartSnapshotSchema } from "../backend/contracts/gate1";
import fixtures from "./fixtures/gate1.json";

test("the cart output schema preserves the original empty-cart wire shape", () => {
  const cart = fixtures.viewCart.emptyCart;
  assert.deepEqual(cartSnapshotSchema.parse(cart), cart);
  assert.equal(
    cartSnapshotSchema.safeParse({ ...cart, user_id: "foreign" }).success,
    false,
  );
  assert.equal(
    cartSnapshotSchema.safeParse({ ...cart, revision: -1 }).success,
    false,
  );
});
