import assert from "node:assert/strict";
import { test } from "node:test";
import { rankSearchResults } from "../backend/commerce/search-ranking";
import { searchArgumentsSchema } from "../backend/contracts/search";
import baseline from "./fixtures/search-sql-baseline.json";

const dish = {
  restaurant_id: "R001",
  restaurant_name: "Chaat Hub",
  cuisine: "South Indian",
  city: "Bengaluru",
  restaurant_rating: 4.5,
  dish_id: "D0001",
  dish_name: "Masala Dosa",
  price: 100,
  spice_level: 2,
  eta_minutes: 25,
  veg_type: "veg" as const,
  jain_friendly: false,
  allergens: [],
};

test("matches normalized whole keywords across trusted fields", () => {
  const results = rankSearchResults([dish], { query: " SOUTH,  Masála DOSA " });
  assert.equal(results.restaurants[0]?.dishes[0]?.id, "D0001");
  assert.deepEqual(
    rankSearchResults([dish], { query: "dosa biryani" }).restaurants,
    [],
  );
  assert.deepEqual(rankSearchResults([dish], { query: "dos" }).restaurants, []);
  assert.deepEqual(rankSearchResults([dish], { query: "!!!" }).restaurants, []);
});

test("weighs dish relevance, rating, spice, price and ETA with stable ID ties", () => {
  const other = { ...dish, restaurant_id: "R002", dish_id: "D0002" };
  const rank = (changes: Partial<typeof dish>, query?: string) =>
    rankSearchResults([{ ...other, ...changes }, dish], {
      query,
      preferred_spice: 2,
    }).restaurants.map(({ id }) => id);
  assert.deepEqual(rank({}), ["R001", "R002"]);
  assert.deepEqual(rank({ restaurant_rating: 4.8 }), ["R002", "R001"]);
  assert.deepEqual(rank({ price: 80 }), ["R002", "R001"]);
  assert.deepEqual(rank({ eta_minutes: 20 }), ["R002", "R001"]);
  assert.deepEqual(rank({ spice_level: 4 }), ["R001", "R002"]);
  assert.deepEqual(
    rank({ dish_name: "Plain Idli", restaurant_name: "Dosa House" }, "dosa"),
    ["R001", "R002"],
  );
});

test("rejects invalid hard limits and foreign user fields", () => {
  for (const input of [
    { limit: 0 },
    { max_spice: 6 },
    { min_rating: 6 },
    { user_id: "foreign" },
  ]) {
    assert.equal(searchArgumentsSchema.safeParse(input).success, false);
  }
});

test("SQL ranking matches the pinned benchmark configuration", async () => {
  const { sqlRanking } = await import("../backend/commerce/search-ranking");
  assert.deepEqual(sqlRanking, baseline.ranking);
});

test("food preferences are independent of eligibility and name keywords", () => {
  const filters = {
    min_spice: 4,
    dish_type: "nonveg",
    max_total: 299,
    preference: "smoky and tangy",
  };
  assert.deepEqual(searchArgumentsSchema.parse(filters), filters);
  for (const bad of [
    { min_spice: 6 },
    { min_spice: -1 },
    { dish_type: "jain" },
    { preference: " " },
    { sort_by: "unknown" },
  ]) {
    assert.equal(searchArgumentsSchema.safeParse(bad).success, false);
  }
});

test("explicit price and ETA ordering take precedence over popularity", () => {
  const rows = [
    dish,
    { ...dish, dish_id: "D0002", restaurant_rating: 1, price: 50 },
    { ...dish, dish_id: "D0003", restaurant_rating: 1, eta_minutes: 10 },
  ];
  for (const [sort_by, id] of [
    ["price", "D0002"],
    ["eta", "D0003"],
  ] as const) {
    assert.equal(
      rankSearchResults(rows, { sort_by }).restaurants[0].dishes[0].id,
      id,
    );
  }
});
