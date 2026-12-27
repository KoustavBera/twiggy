import assert from "node:assert/strict";
import { test } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import {
  filterMixedCandidates,
  rankSearchResults,
  requiredChanges,
  type SearchCandidate,
} from "../backend/commerce/search-ranking";
import { evalTokenRequestSchema } from "../backend/contracts/gate1";
import { menuArgumentsSchema } from "../backend/contracts/menu";
import {
  orderHistorySchema,
  placeOrderOutputSchema,
} from "../backend/contracts/order";
import { evalOrderingProfileSchema } from "../backend/contracts/profile";
import {
  searchArgumentsSchema,
  searchResultsSchema,
  searchTrace,
} from "../backend/contracts/search";
import { createGenieTurn } from "../backend/genie/graph";
import {
  summarizeThreadForModel,
  type ThreadState,
} from "../backend/genie/thread-state";

const signal = new AbortController().signal;
const orderId1 = "11111111-1111-4111-8111-111111111111";
const orderId2 = "22222222-2222-4222-8222-222222222222";

const unusedWrites = {
  get_menu: async () => assert.fail("Unexpected get_menu"),
  view_cart: async () => assert.fail("Unexpected view_cart"),
  add_to_cart: async () => assert.fail("Unexpected add_to_cart"),
  update_cart: async () => assert.fail("Unexpected update_cart"),
  preview_order: async () => assert.fail("Unexpected preview_order"),
  place_order: async () => assert.fail("Unexpected place_order"),
  track_order: async () => assert.fail("Unexpected track_order"),
  cancel_order: async () => assert.fail("Unexpected cancel_order"),
  get_order_history: async () => assert.fail("Unexpected get_order_history"),
};

const chaatDishes: SearchCandidate[] = [
  {
    restaurant_id: "R001",
    restaurant_name: "Chaat Hub 1",
    city: "Bengaluru",
    cuisine: "South Indian",
    restaurant_rating: 4.7,
    dish_id: "D0001",
    dish_name: "Mysore Masala Dosa",
    price: 343,
    eta_minutes: 35,
    spice_level: 4,
    veg_type: "veg",
    jain_friendly: false,
    allergens: [],
  },
  {
    restaurant_id: "R001",
    restaurant_name: "Chaat Hub 1",
    city: "Bengaluru",
    cuisine: "South Indian",
    restaurant_rating: 4.7,
    dish_id: "D0012",
    dish_name: "Mysore Masala Dosa (Special)",
    price: 343,
    eta_minutes: 43,
    spice_level: 5,
    veg_type: "veg",
    jain_friendly: false,
    allergens: [],
  },
  {
    restaurant_id: "R001",
    restaurant_name: "Chaat Hub 1",
    city: "Bengaluru",
    cuisine: "South Indian",
    restaurant_rating: 4.7,
    dish_id: "D0023",
    dish_name: "Lemon Rice (Combo)",
    price: 228,
    eta_minutes: 37,
    spice_level: 1,
    veg_type: "veg",
    jain_friendly: true,
    allergens: ["peanut"],
  },
  {
    restaurant_id: "R001",
    restaurant_name: "Chaat Hub 1",
    city: "Bengaluru",
    cuisine: "South Indian",
    restaurant_rating: 4.7,
    dish_id: "D0025",
    dish_name: "Mysore Masala Dosa (Large)",
    price: 343,
    eta_minutes: 35,
    spice_level: 4,
    veg_type: "veg",
    jain_friendly: false,
    allergens: [],
  },
  {
    restaurant_id: "R001",
    restaurant_name: "Chaat Hub 1",
    city: "Bengaluru",
    cuisine: "South Indian",
    restaurant_rating: 4.7,
    dish_id: "D0009",
    dish_name: "Rava Upma (Regular)",
    price: 228,
    eta_minutes: 43,
    spice_level: 2,
    veg_type: "veg",
    jain_friendly: true,
    allergens: ["gluten", "tree_nut"],
  },
];

test("separate restaurant_name enforces dish-only query matching, tracks total_matches, and fixes single-word venue stripping", () => {
  // With restaurant_name set, "chaat" must NOT borrow from restaurant_name.
  assert.deepEqual(
    rankSearchResults(chaatDishes, {
      query: "chaat",
      restaurant_name: "Chaat Hub 1",
    }).restaurants,
    [],
  );
  // Required changes respects dish-only terms when restaurant_name is split.
  assert.equal(
    requiredChanges(chaatDishes, {
      query: "chaat",
      restaurant_name: "Chaat Hub 1",
      max_total: 100,
    }),
    undefined,
  );
  // All 5 dishes grouped into one restaurant expose total_matches and has_more.
  const all = rankSearchResults(chaatDishes, {
    restaurant_name: "Chaat Hub 1",
  });
  assert.equal(all.restaurants.length, 1);
  assert.equal(all.restaurants[0]!.dishes.length, 3);
  assert.equal(all.restaurants[0]!.total_matches, 5);
  assert.equal(all.restaurants[0]!.has_more, true);
  assert.equal(all.restaurants[0]!.dishes[0]!.restaurant_id, "R001");
  assert.ok(searchResultsSchema.safeParse(all).success);

  // Single-word venue name is stripped by exact token boundary.
  const singleWordVenue = {
    ...chaatDishes[0]!,
    restaurant_name: "Nando",
    dish_name: "Peri Peri Fries",
  };
  assert.deepEqual(
    filterMixedCandidates([singleWordVenue], ["peri", "fries", "nando"]),
    [singleWordVenue],
  );
  // Single-word cuisine stays strict (does not let non-biryani match).
  const biryaniVenue = {
    ...chaatDishes[2]!,
    cuisine: "Biryani",
  };
  assert.deepEqual(filterMixedCandidates([biryaniVenue], ["biryani"]), []);
});

test("search, menu, profile, and order contracts enforce hardened invariants", () => {
  // Contradictory spice bounds rejected on both search and menu.
  for (const bad of [
    { min_spice: 5, max_spice: 1 },
    { min_spice: 4, preferred_spice: 2 },
    { max_spice: 2, preferred_spice: 4 },
  ]) {
    assert.equal(searchArgumentsSchema.safeParse(bad).success, false);
    assert.equal(
      menuArgumentsSchema.safeParse({ restaurant_id: "R001", ...bad }).success,
      false,
    );
  }
  assert.ok(
    searchArgumentsSchema.safeParse({
      min_spice: 2,
      preferred_spice: 3,
      max_spice: 4,
      restaurant_name: "Chaat Hub 1",
      query: "Mysore Masala Dosa",
    }).success,
  );
  // searchTrace hides restaurant_name alongside query/preference/cuisine.
  const traced = searchTrace({
    query: "dosa",
    restaurant_name: "Chaat Hub 1",
    cuisine: "South Indian",
    preference: "crispy",
    max_total: 350,
  });
  assert.deepEqual(traced, { max_total: 350 });

  // Irrelevant venue-level filters rejected on get_menu.
  for (const leaked of [
    { cuisine: "South Indian" },
    { min_rating: 4 },
    { restaurant_name: "Chaat Hub 1" },
  ]) {
    assert.equal(
      menuArgumentsSchema.safeParse({ restaurant_id: "R001", ...leaked })
        .success,
      false,
    );
  }

  // evalTokenRequestSchema & evalOrderingProfileSchema reject unknown fields, duplicates, bad cities, non-finite budget.
  const validProfile = {
    diet: "veg",
    allergens: ["peanut"],
    city: "bengaluru",
    budget: 500,
  };
  assert.ok(evalTokenRequestSchema.safeParse(validProfile).success);
  assert.ok(evalOrderingProfileSchema.safeParse(validProfile).success);
  for (const bad of [
    { ...validProfile, extra: true },
    { ...validProfile, allergens: ["peanut", "peanut"] },
    { ...validProfile, city: "Atlantis" },
    { ...validProfile, budget: Number.POSITIVE_INFINITY },
  ]) {
    assert.equal(evalTokenRequestSchema.safeParse(bad).success, false);
    assert.equal(evalOrderingProfileSchema.safeParse(bad).success, false);
  }

  // placeOrderOutputSchema reports a meaningful issue message on mismatched variant.
  const badPlaced = placeOrderOutputSchema.safeParse({
    status: "PLACED",
    total: 500,
  });
  assert.equal(badPlaced.success, false);
  assert.ok(badPlaced.error.issues.length > 0);
  assert.ok(badPlaced.error.issues.some((i) => i.message.length > 0));

  // orderHistorySchema accepts optional eta_minutes and cancelled_at.
  assert.ok(
    orderHistorySchema.safeParse({
      orders: [
        {
          order_id: orderId1,
          placed_at: "2026-12-27T10:00:00.000Z",
          restaurant: { id: "R001", name: "Chaat Hub 1" },
          items: [
            { dish_id: "D0001", name: "Dosa", quantity: 1, unit_price: 343 },
          ],
          total: 343,
          eta_minutes: 35,
          cancelled_at: null,
          status: "PLACED",
        },
      ],
    }).success,
  );
});

test("Genie preserves dish_query and restaurant_name for '<dish> from <restaurant>', enriches thread state, and skips memory", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);
  const threadId = "thread-dish-from-venue";
  const searchCalls: unknown[] = [];
  let memoryRecalls = 0;

  const reply = await run(
    [{ role: "user", content: "Show me Mysore Masala Dosa from Chaat Hub 1." }],
    {
      decide: async () => ({
        action: "search_restaurants",
        change: "new",
        use_memory: true,
        max_dish_price_inr: null,
        dish_query: "Mysore Masala Dosa",
        restaurant_name: "Chaat Hub 1",
        heat: null,
        sort_by: null,
        input: { cuisine: "South Indian", min_rating: 4 },
      }),
      memory: {
        saveTaste: async () => assert.fail("Unexpected saveTaste"),
        recallTastes: async () => {
          memoryRecalls += 1;
          return {
            ok: true,
            hints: [{ preference: "sweet" }],
            trace: {
              op: "recall",
              status: "recalled",
              count: 1,
              applied: [],
              durationMs: 1,
            },
          };
        },
      },
      tools: {
        ...unusedWrites,
        search_restaurants: async (input) => {
          searchCalls.push(input);
          return {
            restaurants: [
              {
                id: "R001",
                name: "Chaat Hub 1",
                city: "Bengaluru",
                cuisine: "South Indian",
                rating: 4.7,
                total_matches: 5,
                has_more: true,
                dishes: [
                  {
                    id: "D0001",
                    restaurant_id: "R001",
                    name: "Mysore Masala Dosa",
                    price: 343,
                    eta_minutes: 35,
                    spice_level: 4,
                    veg_type: "veg",
                    jain_friendly: false,
                    allergens: [],
                  },
                  {
                    id: "D0012",
                    restaurant_id: "R001",
                    name: "Mysore Masala Dosa (Special)",
                    price: 343,
                    eta_minutes: 43,
                    spice_level: 5,
                    veg_type: "veg",
                    jain_friendly: false,
                    allergens: [],
                  },
                ],
              },
            ],
          };
        },
      },
    },
    signal,
    threadId,
  );

  assert.equal(memoryRecalls, 0);
  assert.deepEqual(searchCalls, [
    {
      query: "Mysore Masala Dosa",
      restaurant_name: "Chaat Hub 1",
      cuisine: "South Indian",
      min_rating: 4,
    },
  ]);
  assert.match(
    reply.text,
    /Here are 2 South Indian options from Chaat Hub 1 matching "Mysore Masala Dosa":/,
  );
  assert.match(reply.text, /Showing 2 of 5 matching dishes/);
  assert.doesNotMatch(reply.text, /Want to check one of these menus/);

  // Follow-up dish_reference strips cuisine/min_rating/restaurant_name before calling get_menu.
  const menuCalls: unknown[] = [];
  const storedBeforeRef = (
    await saver.getTuple({ configurable: { thread_id: threadId } })
  )?.checkpoint.channel_values.thread as ThreadState;
  assert.deepEqual(storedBeforeRef.activeRestaurant, {
    id: "R001",
    name: "Chaat Hub 1",
  });
  assert.equal(storedBeforeRef.displayed[0]?.price, 343);
  assert.equal(storedBeforeRef.displayed[0]?.spiceLevel, 4);
  assert.equal(storedBeforeRef.displayed[0]?.vegType, "veg");

  await run(
    [{ role: "user", content: "Tell me more about the first one" }],
    {
      decide: async () => ({ action: "dish_reference", position: 1 }),
      tools: {
        ...unusedWrites,
        search_restaurants: async () =>
          assert.fail("Unexpected search_restaurants"),
        get_menu: async (input) => {
          menuCalls.push(input);
          return {
            mode: "targeted",
            restaurant: {
              id: "R001",
              name: "Chaat Hub 1",
              city: "Bengaluru",
              cuisine: "South Indian",
              rating: 4.7,
              is_open: true,
            },
            dishes: [
              {
                id: "D0001",
                name: "Mysore Masala Dosa",
                price: 343,
                eta_minutes: 35,
                spice_level: 4,
                veg_type: "veg",
                jain_friendly: false,
                allergens: [],
                eligible: true,
                exclusion_reasons: [],
              },
            ],
          };
        },
      },
    },
    signal,
    threadId,
  );
  assert.deepEqual(menuCalls, [
    {
      restaurant_id: "R001",
      query: "Mysore Masala Dosa",
    },
  ]);
});

test("find_substitute enforces heat/preference user grounding and strips venue-level filters from prior search", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);
  const threadId = "thread-sub-grounding";
  const menuCalls: unknown[] = [];

  await run(
    [{ role: "user", content: "South Indian food from Chaat Hub 1" }],
    {
      decide: async () => ({
        action: "search_restaurants",
        change: "new",
        max_dish_price_inr: 400,
        dish_query: null,
        restaurant_name: "Chaat Hub 1",
        heat: null,
        sort_by: null,
        input: { cuisine: "South Indian", min_rating: 4 },
      }),
      tools: {
        ...unusedWrites,
        search_restaurants: async () => ({ restaurants: [] }),
      },
    },
    signal,
    threadId,
  );

  await run(
    [{ role: "user", content: "Swap it for something milder" }],
    {
      decide: async () => ({
        action: "find_substitute",
        dish_id: null,
        milder: true,
        max_dish_price_inr: null,
        dish_query: null,
        heat: { user_phrase: "super fiery", bounds: { max_spice: 2 } },
        sort_by: null,
        input: { preference: "hallucinated smoky" },
      }),
      tools: {
        ...unusedWrites,
        search_restaurants: async () =>
          assert.fail("Unexpected search_restaurants"),
        view_cart: async () => ({
          restaurant: { id: "R001", name: "Chaat Hub 1" },
          items: [
            {
              dish_id: "D0001",
              name: "Mysore Masala Dosa",
              quantity: 1,
              unit_price: 343,
            },
          ],
          total: 343,
          eta_minutes: 35,
          revision: 1,
          warnings: [],
          can_checkout: true,
        }),
        get_menu: async (input) => {
          menuCalls.push(input);
          return {
            mode: "targeted",
            restaurant: {
              id: "R001",
              name: "Chaat Hub 1",
              city: "Bengaluru",
              cuisine: "South Indian",
              rating: 4.7,
              is_open: true,
            },
            dishes: [],
          };
        },
      },
    },
    signal,
    threadId,
  );

  assert.deepEqual(menuCalls, [
    {
      restaurant_id: "R001",
      reference_dish_id: "D0001",
      milder: true,
      max_total: 400,
    },
  ]);
});

test("Genie validates decision cross-field rules, forwards add_to_cart constraints, and resolves order_position privately", async () => {
  const run = createGenieTurn();
  const baseTools = {
    ...unusedWrites,
    search_restaurants: async () => assert.fail("Unexpected search"),
  };

  for (const invalidDecision of [
    {
      action: "search_restaurants",
      change: "new",
      max_dish_price_inr: null,
      dish_query: null,
      restaurant_name: null,
      heat: { user_phrase: "spicy", bounds: {} },
      sort_by: null,
      input: null,
    },
    {
      action: "update_cart",
      operation: "clear",
      dish_id: null,
      position: null,
      replacement_dish_id: null,
      replacement_position: null,
      quantity: 2,
    },
    {
      action: "update_cart",
      operation: "set_quantity",
      dish_id: null,
      position: null,
      replacement_dish_id: null,
      replacement_position: null,
      quantity: null,
    },
    {
      action: "update_cart",
      operation: "swap",
      dish_id: null,
      position: null,
      replacement_dish_id: null,
      replacement_position: 1,
      quantity: 2,
    },
    {
      action: "save_preference",
      preferred_spice: 4,
      preference: null,
      reject_reason: "temporary",
    },
    {
      action: "save_preference",
      preferred_spice: null,
      preference: null,
      reject_reason: null,
    },
  ]) {
    await assert.rejects(
      run(
        [{ role: "user", content: "test" }],
        { decide: async () => invalidDecision, tools: baseTools },
        signal,
      ),
    );
  }

  // add_to_cart forwards per-order constraints cleanly.
  const addCalls: unknown[] = [];
  await run(
    [{ role: "user", content: "Add D0001 and keep my order under ₹500" }],
    {
      decide: async () => ({
        action: "add_to_cart",
        dish_id: "D0001",
        position: null,
        quantity: 1,
        constraints: {
          diet: "veg",
          max_order_total_inr: 500,
          max_eta_minutes: 30,
        },
      }),
      tools: {
        ...baseTools,
        add_to_cart: async (input) => {
          addCalls.push(input);
          return {
            restaurant: { id: "R001", name: "Chaat Hub 1" },
            items: [
              {
                dish_id: "D0001",
                name: "Mysore Masala Dosa",
                quantity: 1,
                unit_price: 343,
              },
            ],
            total: 343,
            eta_minutes: 35,
            revision: 1,
            warnings: [],
            can_checkout: true,
          };
        },
      },
    },
    signal,
  );
  assert.equal(addCalls.length, 1);
  assert.deepEqual((addCalls[0] as Record<string, unknown>).constraints, {
    diet: "veg",
    max_total: 500,
    max_eta_minutes: 30,
  });

  // get_order_history exposes numbered recentOrders without raw UUIDs, and track_order resolves order_position.
  const saver = new MemorySaver();
  const orderRun = createGenieTurn(saver);
  const orderThread = "thread-order-position";
  const trackedIds: string[] = [];

  const history = await orderRun(
    [{ role: "user", content: "Show my recent orders" }],
    {
      decide: async () => ({ action: "get_order_history", limit: 10 }),
      tools: {
        ...baseTools,
        get_order_history: async () => ({
          orders: [
            {
              order_id: orderId1,
              placed_at: "2026-12-27T11:00:00.000Z",
              restaurant: { id: "R001", name: "Chaat Hub 1" },
              items: [
                {
                  dish_id: "D0001",
                  name: "Dosa",
                  quantity: 1,
                  unit_price: 343,
                },
              ],
              total: 343,
              status: "PLACED",
            },
            {
              order_id: orderId2,
              placed_at: "2026-12-26T11:00:00.000Z",
              restaurant: { id: "R002", name: "Biryani House 2" },
              items: [
                {
                  dish_id: "D0050",
                  name: "Biryani",
                  quantity: 1,
                  unit_price: 290,
                },
              ],
              total: 290,
              status: "DELIVERED",
            },
          ],
        }),
      },
    },
    signal,
    orderThread,
  );
  assert.match(history.text, /1\. Chaat Hub 1/);
  assert.match(history.text, /2\. Biryani House 2/);
  assert.ok(!history.text.includes(orderId1));
  assert.ok(!history.text.includes(orderId2));

  await orderRun(
    [{ role: "user", content: "Track order 2" }],
    {
      decide: async (_m, _s, thread) => {
        const modelView = JSON.stringify(summarizeThreadForModel(thread));
        assert.ok(!modelView.includes(orderId1));
        assert.ok(!modelView.includes(orderId2));
        assert.match(modelView, /"position":2/);
        return { action: "track_order", order_id: null, order_position: 2 };
      },
      tools: {
        ...baseTools,
        track_order: async (input) => {
          trackedIds.push(input.order_id);
          return {
            order_id: input.order_id,
            status: "DELIVERED",
            progress_percent: 100,
            remaining_seconds: 0,
            eta_minutes: 30,
            expected_delivery_at: "2026-12-26T11:30:00.000Z",
            cancelled_at: null,
            accelerated: false,
            can_cancel: false,
          };
        },
      },
    },
    signal,
    orderThread,
  );
  assert.deepEqual(trackedIds, [orderId2]);

  // Out-of-bounds order_position clarifies instead of falling back to lastOrderId.
  const oob = await orderRun(
    [{ role: "user", content: "Track order 9" }],
    {
      decide: async () => ({
        action: "track_order",
        order_id: null,
        order_position: 9,
      }),
      tools: baseTools,
    },
    signal,
    orderThread,
  );
  assert.match(oob.text, /Which order/i);
  assert.deepEqual(trackedIds, [orderId2]);
});
