import assert from "node:assert/strict";
import { test } from "node:test";
import {
  menuArgumentsSchema,
  menuResultsSchema,
} from "../backend/contracts/menu";

test("restaurant_id is the only required menu argument", () => {
  assert.deepEqual(menuArgumentsSchema.parse({ restaurant_id: "R001" }), {
    restaurant_id: "R001",
  });
  assert.equal(menuArgumentsSchema.safeParse({ query: "dosa" }).success, false);
  assert.equal(
    menuArgumentsSchema.safeParse({ restaurant_id: "R001", max_total: -1 })
      .success,
    false,
  );
  assert.equal(
    menuArgumentsSchema.safeParse({
      restaurant_id: "R001",
      user_id: "another-user",
    }).success,
    false,
  );
});

test("targeted menu results reject excluded rows", () => {
  const restaurant = {
    id: "R001",
    name: "Test",
    city: "Bengaluru",
    cuisine: "Indian",
    rating: 4,
    is_open: true,
  };
  const dish = {
    id: "D0001",
    name: "Dosa",
    price: 100,
    eta_minutes: 20,
    spice_level: 0,
    veg_type: "veg",
    jain_friendly: true,
    allergens: ["peanut"],
    eligible: false,
    exclusion_reasons: ["allergen_excluded"],
  };
  assert.ok(
    menuResultsSchema.safeParse({ restaurant, mode: "browse", dishes: [dish] })
      .success,
  );
  assert.equal(
    menuResultsSchema.safeParse({
      restaurant,
      mode: "targeted",
      dishes: [dish],
    }).success,
    false,
  );
});
