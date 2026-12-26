import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import {
  dishEtaMinutes,
  eligibleDishConditions,
  resolveOrderingConstraints,
  travelMinutes,
} from "../backend/commerce/checks";
import { loadCatalogue } from "../backend/db/catalogue";
import { migrationDatabase } from "../backend/db/migration-target";
import { dishes, restaurants } from "../backend/db/schema";
import type { OrderingProfile } from "../backend/contracts/profile";

let check = "setup";

async function run() {
  const source = loadCatalogue();
  const restaurantById = new Map(
    source.restaurants.map((row) => [row.id, row]),
  );
  const profile: OrderingProfile = {
    city: "Mumbai",
    diet: "nonveg",
    allergens: [],
    budget: 1,
  };
  const { db, close } = migrationDatabase();
  try {
    await db.transaction(
      async (tx) => {
        const query = async (
          preferences: OrderingProfile,
          request: unknown = {},
        ) => {
          const constraints = resolveOrderingConstraints(preferences, request);
          return tx
            .select({
              id: dishes.id,
              eta: dishEtaMinutes(constraints.destination),
            })
            .from(dishes)
            .innerJoin(restaurants, eq(dishes.restaurant_id, restaurants.id))
            .where(eligibleDishConditions(constraints))
            .orderBy(dishes.id);
        };

        const expected = source.dishes.flatMap((dish) => {
          const restaurant = restaurantById.get(dish.restaurant_id)!;
          if (!restaurant.is_open || restaurant.city !== profile.city)
            return [];
          const { destination } = resolveOrderingConstraints(profile);
          return [
            {
              dish,
              id: dish.id,
              eta: Math.ceil(
                dish.prep_minutes + travelMinutes(restaurant, destination),
              ),
            },
          ];
        });
        const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort();

        for (const diet of ["jain", "veg", "eggetarian", "nonveg"] as const) {
          check = `diet ${diet}`;
          const matches = expected.filter(({ dish }) => {
            if (diet === "jain")
              return dish.veg_type === "veg" && dish.jain_friendly;
            if (diet === "veg") return dish.veg_type === "veg";
            if (diet === "eggetarian") return dish.veg_type !== "nonveg";
            return true;
          });
          assert.ok(matches.length > 0);
          const actual = await query({ ...profile, diet });
          assert.deepEqual(ids(actual), ids(matches), diet);
          if (diet === "nonveg") {
            const etaById = new Map(matches.map(({ id, eta }) => [id, eta]));
            for (const row of actual)
              assert.equal(row.eta, etaById.get(row.id));
          }
        }

        for (const allergen of [
          "dairy",
          "egg",
          "gluten",
          "peanut",
          "shellfish",
          "soy",
          "tree_nut",
        ] as const) {
          const matches = expected.filter(
            ({ dish }) => !dish.allergens.includes(allergen),
          );
          check = `allergen ${allergen}`;
          assert.ok(
            matches.length > 0 && matches.length < expected.length,
            allergen,
          );
          assert.deepEqual(
            ids(await query({ ...profile, allergens: [allergen] })),
            ids(matches),
          );
        }
        check = "combined exclusions";
        const combined = await query(
          { ...profile, allergens: ["peanut"] },
          { exclude_allergens: ["soy"] },
        );
        assert.deepEqual(
          ids(combined),
          ids(
            expected.filter(
              ({ dish }) =>
                !dish.allergens.includes("peanut") &&
                !dish.allergens.includes("soy"),
            ),
          ),
        );

        check = "budget and ETA thresholds";
        const [sample] = expected;
        const cap = sample.dish.price;
        const deadline = sample.eta;
        const atLimits = await query(profile, {
          max_total: cap,
          max_eta_minutes: deadline,
        });
        assert.deepEqual(
          ids(atLimits),
          ids(
            expected.filter(
              ({ dish, eta }) => dish.price <= cap && eta <= deadline,
            ),
          ),
        );
        assert.ok(atLimits.some(({ id }) => id === sample.id));
        assert.ok(
          !(await query(profile, { max_total: cap - 0.5 })).some(
            ({ id }) => id === sample.id,
          ),
        );
        assert.ok(
          !(await query(profile, { max_eta_minutes: deadline - 1 })).some(
            ({ id }) => id === sample.id,
          ),
        );

        check = "saved destination";
        const signpost = restaurantById.get(sample.dish.restaurant_id)!;
        const atRestaurant = await query({
          ...profile,
          address: { label: "Fixture", lat: signpost.lat, lng: signpost.lng },
        });
        assert.equal(
          atRestaurant.find(({ id }) => id === sample.id)?.eta,
          sample.dish.prep_minutes,
        );
      },
      { accessMode: "read only" },
    );
    console.log(
      "Verified PostgreSQL eligibility for four diets, seven allergens, city, closures, price and ETA boundaries.",
    );
  } finally {
    await close();
  }
}

run().catch((error: unknown) => {
  const label =
    error instanceof assert.AssertionError
      ? "catalogue expectation mismatch"
      : "database query or connection failure";
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  const code = (cause as { code?: unknown } | null)?.code;
  const suffix =
    typeof code === "string" && /^[A-Z0-9_]{2,20}$/.test(code)
      ? ` (${code})`
      : "";
  console.error(`Commerce checks failed during ${check}: ${label}${suffix}`);
  process.exitCode = 1;
});
