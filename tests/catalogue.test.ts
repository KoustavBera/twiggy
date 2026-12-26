import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCatalogue, parseCatalogue } from "../backend/db/catalogue";

test("loads the original catalogue IDs, links and zero-spice rows", () => {
  const { restaurants, dishes } = loadCatalogue();
  assert.equal(restaurants.length, 120);
  assert.equal(dishes.length, 3000);
  assert.equal(dishes.filter((dish) => dish.spice_level === 0).length, 430);
  assert.equal(
    restaurants.filter((restaurant) => !restaurant.is_open).length,
    9,
  );
  assert.equal(
    dishes.find((dish) => dish.id === "D0001")?.restaurant_id,
    "R001",
  );
});

test("rejects duplicate IDs, broken links and invalid allergen tags", () => {
  const { restaurants, dishes } = loadCatalogue();
  const first = dishes[0];
  assert.throws(
    () => parseCatalogue(restaurants, [first, ...dishes.slice(0, -1)]),
    /IDs/,
  );
  assert.throws(
    () =>
      parseCatalogue(restaurants, [
        { ...first, restaurant_id: "R999" },
        ...dishes.slice(1),
      ]),
    /restaurant link/,
  );
  assert.throws(() =>
    parseCatalogue(restaurants, [
      { ...first, allergens: ["unknown"] },
      ...dishes.slice(1),
    ]),
  );
});
