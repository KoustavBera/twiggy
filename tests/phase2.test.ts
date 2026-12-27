import assert from "node:assert/strict";
import { test } from "node:test";
import { menuArgumentsSchema } from "../backend/contracts/menu";
import {
  rankSubstitutes,
  requiredChanges,
  mergeHybridResults,
  type SearchCandidate,
} from "../backend/commerce/search-ranking";
import { describeDish, noMatch } from "../backend/genie/recommendations";

const ref: SearchCandidate = {
  restaurant_id: "R001",
  restaurant_name: "Cafe",
  city: "Pune",
  cuisine: "Indian",
  restaurant_rating: 4,
  dish_id: "D0001",
  dish_name: "Masala Dosa",
  price: 210,
  eta_minutes: 35,
  spice_level: 4,
  veg_type: "veg",
  jain_friendly: false,
  allergens: ["dairy"],
};
const near = { ...ref, dish_id: "D0002", spice_level: 3 };
const far = { ...near, dish_id: "D0003", dish_name: "Rice", spice_level: 1 };
test("reference menus are opt-in and reject invalid IDs", () => {
  assert.ok(
    menuArgumentsSchema.safeParse({
      restaurant_id: "R001",
      reference_dish_id: "D0001",
      milder: true,
    }).success,
  );
  assert.ok(
    !menuArgumentsSchema.safeParse({
      restaurant_id: "R001",
      reference_dish_id: "bad",
    }).success,
  );
});
test("stored-vector order and attribute fallback never return the source or a foreign dish", () => {
  const rows = [
    ref,
    far,
    near,
    { ...near, dish_id: "D0004", restaurant_id: "R002" },
  ];
  assert.deepEqual(
    rankSubstitutes(rows, ref, {}, []).map((r) => r.dish_id),
    ["D0002", "D0003"],
  );
  assert.deepEqual(
    rankSubstitutes(rows, ref, {}, ["D0003", "D0002"]).map((r) => r.dish_id),
    ["D0003", "D0002"],
  );
  assert.deepEqual(rankSubstitutes(rows, ref, { query: "dosa" }, ["D0003"]), [
    near,
  ]);
});
test("diagnostics never combine thresholds from different items or expose ineligible dishes", () => {
  const changes = requiredChanges(
    [ref, { ...far, price: 220, eta_minutes: 31 }],
    { max_total: 200, max_eta_minutes: 30 },
  );
  assert.deepEqual(changes, { max_total: 210, max_eta_minutes: 35 });
  assert.equal(
    requiredChanges([ref], { max_total: 200, query: "pizza" }),
    undefined,
  );
  assert.equal(
    requiredChanges([ref], { max_total: 210, max_eta_minutes: 35 }),
    undefined,
  );
  const text = noMatch(changes);
  assert.match(text, /₹210/);
  assert.match(text, /35 min/);
  assert.equal(text.match(/\?/g)?.length, 1);
  assert.doesNotMatch(text, /Masala/);
  assert.doesNotMatch(noMatch(), /loosen|diet|allerg/i);
});
test("each explanation uses that dish's price, ETA, heat and tags", () => {
  assert.match(describeDish(ref), /₹210.*35 min.*4\/5.*dairy/);
  assert.match(
    describeDish({ ...far, allergens: [] }),
    /1\/5.*no listed allergen tags/i,
  );
});
test("fusion experiments preserve defaults and stable ties", () => {
  const first = (weight: number) =>
    mergeHybridResults([near, far], [far, near], 3, undefined, weight)
      .restaurants[0].dishes[0].id;
  assert.equal(first(1), "D0002");
  assert.equal(first(2), "D0003");
  assert.equal(first(0.5), "D0002");
});

test("a diagnostic identifies a single flexible limit and never changes the request", () => {
  const options = Object.freeze({ max_total: 200, max_eta_minutes: 40 });
  assert.deepEqual(requiredChanges([ref], options), { max_total: 210 });
  assert.deepEqual(
    requiredChanges([ref], { max_total: 300, max_eta_minutes: 30 }),
    { max_eta_minutes: 35 },
  );
  assert.equal(requiredChanges([], { max_total: 1 }), undefined);
  assert.equal(noMatch({ max_eta_minutes: 35 }).match(/\?/g)?.length, 1);
});
