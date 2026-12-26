import assert from "node:assert/strict";
import { test } from "node:test";
import {
  orderingProfileSchema,
  storedOrderingProfileSchema,
} from "../backend/contracts/profile";

const legacy = {
  city: "Pune",
  diet: "veg",
  allergens: ["peanut"],
  budget: 500,
};
const address = { label: "Fixture address", lat: 18.52, lng: 73.85 };

test("normalizes legacy profiles and preserves a supplied address", () => {
  assert.deepEqual(storedOrderingProfileSchema.parse(legacy), {
    ...legacy,
    address: null,
  });
  assert.deepEqual(orderingProfileSchema.parse({ ...legacy, address }), {
    ...legacy,
    address,
  });
});

test("rejects foreign owner fields and invalid coordinates", () => {
  assert.equal(
    orderingProfileSchema.safeParse({ ...legacy, address, user_id: "foreign" })
      .success,
    false,
  );
  assert.equal(
    orderingProfileSchema.safeParse({
      ...legacy,
      address: { ...address, lat: 91 },
    }).success,
    false,
  );
});
