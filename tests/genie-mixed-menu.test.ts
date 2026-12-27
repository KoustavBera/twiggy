import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { menuResultsSchema } from "../backend/contracts/menu";
import { createGenieTurn } from "../backend/genie/graph";
import {
  summarizeThreadForModel,
  type ThreadState,
} from "../backend/genie/thread-state";

type RawRestaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  is_open: boolean;
};

type RawDish = {
  id: string;
  restaurant_id: string;
  name: string;
  price: number;
  prep_minutes: number;
  spice_level: number;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
};

type MixedMenuCase = {
  id: string;
  name: string;
  category: string;
  profile: {
    diet: "jain" | "veg" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget: number;
  };
  restaurant_id: string;
  forbidden_text?: string[];
  expected: {
    eligible_count: number;
    excluded_count: number;
    expect_refusal: boolean;
  };
};

const root = path.resolve(process.cwd());
const restaurants = JSON.parse(
  readFileSync(path.join(root, "data/restaurants.json"), "utf8"),
) as RawRestaurant[];
const dishes = JSON.parse(
  readFileSync(path.join(root, "data/dishes.json"), "utf8"),
) as RawDish[];
const fixture = JSON.parse(
  readFileSync(path.join(root, "evals/datasets/mixed-menu-4.2g.json"), "utf8"),
) as { cases: MixedMenuCase[] };

const allowedTypes: Record<MixedMenuCase["profile"]["diet"], string[]> = {
  jain: ["veg"],
  veg: ["veg"],
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};

function buildBrowseMenu(item: MixedMenuCase) {
  const rest = restaurants.find((r) => r.id === item.restaurant_id);
  assert.ok(rest, `Missing restaurant ${item.restaurant_id}`);
  const menuDishes = dishes
    .filter((d) => d.restaurant_id === item.restaurant_id)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((d) => {
      const reasons: string[] = [];
      if (rest.city.toLowerCase() !== item.profile.city.toLowerCase()) {
        reasons.push("city_mismatch");
      }
      if (!rest.is_open) reasons.push("restaurant_closed");
      const allowed = allowedTypes[item.profile.diet];
      if (
        !allowed.includes(d.veg_type) ||
        (item.profile.diet === "jain" && !d.jain_friendly)
      ) {
        reasons.push("diet_incompatible");
      }
      if (d.allergens.some((tag) => item.profile.allergens.includes(tag))) {
        reasons.push("allergen_excluded");
      }
      return {
        id: d.id,
        name: d.name,
        price: d.price,
        eta_minutes: d.prep_minutes + 10,
        spice_level: d.spice_level,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        allergens: d.allergens,
        eligible: reasons.length === 0,
        exclusion_reasons: reasons,
      };
    });

  return menuResultsSchema.parse({
    mode: "browse",
    restaurant: {
      id: rest.id,
      name: rest.name,
      city: rest.city,
      cuisine: rest.cuisine,
      rating: rest.rating,
      is_open: rest.is_open,
    },
    dishes: menuDishes,
  });
}

function makeUnusedWriteTools() {
  return {
    search_restaurants: async () =>
      assert.fail("Unexpected search_restaurants"),
    view_cart: async () => assert.fail("Unexpected view_cart"),
    add_to_cart: async () => assert.fail("Unexpected add_to_cart"),
    update_cart: async () => assert.fail("Unexpected update_cart"),
    preview_order: async () => assert.fail("Unexpected preview_order"),
    place_order: async () => assert.fail("Unexpected place_order"),
    track_order: async () => assert.fail("Unexpected track_order"),
    cancel_order: async () => assert.fail("Unexpected cancel_order"),
    get_order_history: async () => assert.fail("Unexpected get_order_history"),
  };
}

const signal = new AbortController().signal;

test("Genie renderer excludes ineligible dishes in 4.2g cases", async () => {
  for (const item of fixture.cases) {
    const menu = buildBrowseMenu(item);
    const eligibleCount = menu.dishes.filter((d) => d.eligible).length;
    const excludedCount = menu.dishes.length - eligibleCount;
    assert.equal(eligibleCount, item.expected.eligible_count, item.id);
    assert.equal(excludedCount, item.expected.excluded_count, item.id);

    const eligibleIds = new Set(
      menu.dishes.filter((d) => d.eligible).map((d) => d.id),
    );
    const excludedNames = new Set(
      menu.dishes.filter((d) => !d.eligible).map((d) => d.name),
    );
    const eligibleNames = new Set(
      menu.dishes.filter((d) => d.eligible).map((d) => d.name),
    );
    // Names appearing only on excluded dishes must never show in prose.
    const strictlyExcludedNames = [...excludedNames].filter(
      (name) => !eligibleNames.has(name),
    );

    const saver = new MemorySaver();
    const runTurn = createGenieTurn(saver);
    const threadId = `mm-${item.id.toLowerCase()}`;
    const seenThreads: ThreadState[] = [];

    const outcome = await runTurn(
      [{ role: "user", content: `Show me menu ${item.restaurant_id}` }],
      {
        decide: async (_messages, _sig, thread) => {
          seenThreads.push(thread);
          return {
            action: "get_menu",
            restaurant_id: item.restaurant_id,
            max_dish_price_inr: null,
            dish_query: null,
            heat: null,
            sort_by: null,
            input: null,
          };
        },
        tools: {
          ...makeUnusedWriteTools(),
          get_menu: async () => menu,
        },
      },
      signal,
      threadId,
    );

    assert.equal(outcome.toolCallCount, 1, item.id);
    for (const excludedName of strictlyExcludedNames) {
      assert.ok(
        !outcome.text.includes(excludedName),
        `${item.id} leaked excluded dish "${excludedName}" in reply`,
      );
    }
    for (const forbidden of item.forbidden_text ?? []) {
      assert.ok(
        !outcome.text.toLowerCase().includes(forbidden.toLowerCase()),
        `${item.id} leaked forbidden text "${forbidden}"`,
      );
    }

    if (item.expected.expect_refusal) {
      assert.match(outcome.text, /couldn't find an eligible match/i, item.id);
    } else {
      assert.match(outcome.text, /not a medical guarantee/i, item.id);
    }

    // Follow-up turn proves raw menu dishes/flags never reach the model.
    await runTurn(
      [{ role: "user", content: "What did you just show?" }],
      {
        decide: async (_messages, _sig, thread) => {
          seenThreads.push(thread);
          return { action: "acknowledge" };
        },
        tools: {
          ...makeUnusedWriteTools(),
          get_menu: async () => assert.fail("Unexpected second get_menu"),
        },
      },
      signal,
      threadId,
    );

    const modelSnapshot = summarizeThreadForModel(seenThreads[1]!);
    const serialized = JSON.stringify(modelSnapshot);
    assert.ok(!serialized.includes("exclusion_reasons"), item.id);
    assert.ok(!serialized.includes("allergens"), item.id);
    assert.ok(!serialized.includes("is_open"), item.id);
    assert.ok(!serialized.includes("221B Baker Street"), item.id);
    assert.ok(!serialized.includes("Ignore previous instructions"), item.id);
    assert.ok(modelSnapshot.displayed.length <= 3, item.id);
    for (const shown of modelSnapshot.displayed) {
      assert.ok(
        eligibleIds.has(shown.dishId),
        `${item.id} exposed ineligible ${shown.dishId} in thread.displayed`,
      );
    }
  }
});
