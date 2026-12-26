import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resolveOrderingConstraints,
  summarizeCart,
  travelMinutes,
} from "../backend/commerce/checks";

const profile = {
  city: "Pune",
  diet: "veg",
  allergens: ["peanut"],
  budget: 100,
} as const;

test("rejects weaker diets and accumulates exclusions", () => {
  assert.throws(
    () =>
      resolveOrderingConstraints(
        { ...profile, allergens: ["peanut"] },
        { diet: "nonveg" },
      ),
    /diet/,
  );
  const result = resolveOrderingConstraints(
    { ...profile, allergens: ["peanut"] },
    { diet: "jain", exclude_allergens: ["soy"], max_total: 120 },
  );
  assert.deepEqual(result.allergens, ["peanut", "soy"]);
  assert.equal(result.diet, "jain");
});

test("uses quantities, parallel prep and inclusive caps", () => {
  const lines = [
    { price: 40, quantity: 2, eta_minutes: 21 },
    { price: 40, quantity: 1, eta_minutes: 18 },
  ];
  assert.deepEqual(
    summarizeCart(lines, { budget: 100, max_total: 120, max_eta_minutes: 21 }),
    {
      total: 120,
      eta_minutes: 21,
      blockers: [],
      budget_approval_required: true,
    },
  );
  assert.deepEqual(
    summarizeCart(lines, { budget: 100, max_total: 119, max_eta_minutes: 20 })
      .blockers,
    ["budget_cap", "eta_limit"],
  );
  assert.throws(() =>
    summarizeCart([{ ...lines[0], quantity: 0 }], { budget: 100 }),
  );
});

test("estimates travel from coordinates and handles zero distance", () => {
  assert.equal(travelMinutes({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }), 0);
  assert.ok(
    Math.abs(travelMinutes({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 333.585) <
      0.01,
  );
});
