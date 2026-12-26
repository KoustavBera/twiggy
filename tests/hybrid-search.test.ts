import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterMixedCandidates,
  mergeHybridResults,
  type SearchCandidate,
} from "../backend/commerce/search-ranking";

const base: SearchCandidate = {
  restaurant_id: "R001",
  restaurant_name: "Chaat Hub 1",
  city: "Pune",
  cuisine: "Biryani",
  restaurant_rating: 4,
  dish_id: "D0001",
  dish_name: "Paneer Biryani",
  price: 200,
  eta_minutes: 25,
  spice_level: 2,
  veg_type: "veg",
  jain_friendly: false,
  allergens: [],
};
const paneer = { ...base, dish_id: "D0002", dish_name: "Paneer Tikka" };
const other = { ...base, dish_id: "D0003", dish_name: "Dal Khichdi" };

test("mixed candidates preserve required dish words rather than borrowing cuisine labels", () => {
  assert.deepEqual(
    filterMixedCandidates([base, paneer, other], ["paneer", "biryani"]),
    [base],
  );
  assert.deepEqual(
    filterMixedCandidates(
      [base, paneer, other],
      ["paneer", "chaat", "hub", "1"],
    ),
    [base, paneer],
  );
});

test("fusion deduplicates and breaks rank ties by original ID", () => {
  assert.deepEqual(
    mergeHybridResults(
      [paneer, base],
      [other, base],
      1,
    ).restaurants[0].dishes.map((row) => row.id),
    ["D0001", "D0002", "D0003"],
  );
});
