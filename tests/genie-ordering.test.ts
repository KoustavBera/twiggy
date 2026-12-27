import assert from "node:assert/strict";
import { test } from "node:test";
import { MemorySaver, type BaseCheckpointSaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { Pool } from "pg";
import { checkpointSchema } from "../backend/genie/checkpoints";
import { createGenieTurn } from "../backend/genie/graph";
import { summarizeThreadForModel } from "../backend/genie/thread-state";

const signal = new AbortController().signal;
const previewId1 = "11111111-1111-4111-8111-111111111111";
const previewId2 = "22222222-2222-4222-8222-222222222222";
const orderId = "33333333-3333-4333-8333-333333333333";
const futureIso = () => new Date(Date.now() + 300_000).toISOString();

function makeCart(total: number, qty = 1, revision = 1) {
  return {
    restaurant: { id: "R001", name: "Crust Corner" },
    items: [
      {
        dish_id: "D0002",
        name: "Veg Pizza",
        quantity: qty,
        unit_price: Math.round(total / qty),
      },
    ],
    total,
    eta_minutes: 25,
    revision,
    warnings: [],
    can_checkout: true,
  };
}

function baseTools() {
  return {
    search_restaurants: async () => ({
      restaurants: [
        {
          id: "R001",
          name: "Crust Corner",
          city: "Bengaluru",
          cuisine: "Italian",
          rating: 4.5,
          dishes: [
            {
              id: "D0001",
              name: "Margherita",
              price: 300,
              eta_minutes: 25,
              spice_level: 1,
              veg_type: "veg",
              jain_friendly: false,
              allergens: ["dairy"],
            },
            {
              id: "D0002",
              name: "Veg Pizza",
              price: 400,
              eta_minutes: 25,
              spice_level: 2,
              veg_type: "veg",
              jain_friendly: false,
              allergens: ["dairy"],
            },
          ],
        },
      ],
    }),
    get_menu: async () => assert.fail("Unexpected get_menu"),
    view_cart: async () => makeCart(400, 1, 1),
    add_to_cart: async () => makeCart(400, 1, 1),
    update_cart: async () => makeCart(800, 2, 2),
    preview_order: async () => ({
      restaurant: { id: "R001", name: "Crust Corner" },
      items: [
        { dish_id: "D0002", name: "Veg Pizza", quantity: 2, unit_price: 400 },
      ],
      total: 800,
      eta_minutes: 25,
      revision: 2,
      delivery_address_summary: "Bengaluru",
      expires_at: futureIso(),
      double_confirmation_required: false,
      confirmation_id: previewId1,
    }),
    place_order: async () => ({
      order_id: orderId,
      status: "PLACED" as const,
      total: 800,
      eta_minutes: 25,
      can_cancel: true,
    }),
    track_order: async () => ({
      order_id: orderId,
      status: "PLACED" as const,
      progress_percent: 5,
      remaining_seconds: 1500,
      eta_minutes: 25,
      expected_delivery_at: futureIso(),
      cancelled_at: null,
      accelerated: false,
      can_cancel: true,
    }),
    cancel_order: async () => ({
      order_id: orderId,
      status: "CANCELLED" as const,
      progress_percent: 5,
      remaining_seconds: 0,
      eta_minutes: 25,
      expected_delivery_at: futureIso(),
      cancelled_at: new Date().toISOString(),
      accelerated: false,
      can_cancel: false,
    }),
    get_order_history: async () => ({ orders: [] }),
  };
}

test("complete conversational ordering flow keeps confirmation IDs private and confirms cancellation", async () => {
  const run = createGenieTurn(new MemorySaver());
  const threadId = "thread-full-order";
  const events: string[] = [];
  const tools = {
    ...baseTools(),
    add_to_cart: async (input: { dish_id: string; quantity: number }) => {
      events.push(`add:${input.dish_id}:${input.quantity}`);
      return makeCart(400, 1, 1);
    },
    update_cart: async (input: {
      action: string;
      dish_id?: string;
      quantity?: number;
    }) => {
      events.push(`update:${input.action}:${input.dish_id}:${input.quantity}`);
      return makeCart(800, 2, 2);
    },
    place_order: async (input: { confirmation_id: string }) => {
      events.push(`place:${input.confirmation_id}`);
      return {
        order_id: orderId,
        status: "PLACED" as const,
        total: 800,
        eta_minutes: 25,
        can_cancel: true,
      };
    },
    cancel_order: async (input: { order_id: string }) => {
      events.push(`cancel:${input.order_id}`);
      return {
        order_id: orderId,
        status: "CANCELLED" as const,
        progress_percent: 5,
        remaining_seconds: 0,
        eta_minutes: 25,
        expected_delivery_at: futureIso(),
        cancelled_at: new Date().toISOString(),
        accelerated: false,
        can_cancel: false,
      };
    },
  };

  // 1. Search
  await run(
    [{ role: "user", content: "Find me a vegetarian pizza under 500" }],
    {
      decide: async () => ({
        action: "search_restaurants",
        change: "new",
        max_dish_price_inr: 500,
        dish_query: "pizza",
        restaurant_name: null,
        heat: null,
        sort_by: null,
        input: { dish_type: "veg" },
      }),
      tools,
    },
    signal,
    threadId,
  );

  // 2. Add second option
  await run(
    [{ role: "user", content: "Add the second one" }],
    {
      decide: async () => ({
        action: "add_to_cart",
        dish_id: null,
        position: 2,
        quantity: 1,
      }),
      tools,
    },
    signal,
    threadId,
  );
  assert.equal(events[0], "add:D0002:1");

  // 3. Make it two (resolves single cart item via view_cart)
  const updated = await run(
    [{ role: "user", content: "Make it two" }],
    {
      decide: async () => ({
        action: "update_cart",
        operation: "set_quantity",
        dish_id: null,
        position: null,
        replacement_dish_id: null,
        replacement_position: null,
        quantity: 2,
      }),
      tools,
    },
    signal,
    threadId,
  );
  assert.equal(events[1], "update:set_quantity:D0002:2");
  assert.match(updated.text, /₹800/);

  // 4. Preview order (must not leak confirmationId)
  const preview = await run(
    [{ role: "user", content: "Place my order" }],
    {
      decide: async () => ({ action: "preview_order" }),
      tools,
    },
    signal,
    threadId,
  );
  assert.ok(!preview.text.includes(previewId1));
  assert.match(preview.text, /Reply "yes"/);

  // 5. Confirm pending (LLM must not see raw confirmationId)
  const placed = await run(
    [{ role: "user", content: "Yes" }],
    {
      decide: async (_m, _s, thread) => {
        const safe = JSON.stringify(summarizeThreadForModel(thread));
        assert.ok(!safe.includes(previewId1));
        return { action: "confirm_pending" };
      },
      tools,
    },
    signal,
    threadId,
  );
  assert.equal(events[2], `place:${previewId1}`);
  assert.match(placed.text, /Order placed!/);

  // 6. Track order
  const tracked = await run(
    [{ role: "user", content: "Track my order" }],
    {
      decide: async () => ({
        action: "track_order",
        order_id: null,
        order_position: null,
      }),
      tools,
    },
    signal,
    threadId,
  );
  assert.match(tracked.text, /Order status: placed/);

  // 7. Cancel requires explicit confirmation first
  const askCancel = await run(
    [{ role: "user", content: "Cancel it" }],
    {
      decide: async () => ({
        action: "cancel_order",
        order_id: null,
        order_position: null,
      }),
      tools,
    },
    signal,
    threadId,
  );
  assert.match(askCancel.text, /Are you sure/);
  assert.equal(events.length, 3);

  const cancelled = await run(
    [{ role: "user", content: "Yes" }],
    {
      decide: async () => ({ action: "confirm_pending" }),
      tools,
    },
    signal,
    threadId,
  );
  assert.equal(events[3], `cancel:${orderId}`);
  assert.match(cancelled.text, /cancelled/i);
});

test("orders above ₹2,000 require two distinct explicit approvals", async () => {
  const run = createGenieTurn(new MemorySaver());
  const threadId = "thread-over-2000";
  const submittedIds: string[] = [];
  const tools = {
    ...baseTools(),
    preview_order: async () => ({
      restaurant: { id: "R001", name: "Crust Corner" },
      items: [
        { dish_id: "D0002", name: "Veg Pizza", quantity: 6, unit_price: 400 },
      ],
      total: 2400,
      eta_minutes: 30,
      revision: 3,
      delivery_address_summary: "Bengaluru",
      expires_at: futureIso(),
      double_confirmation_required: true,
      confirmation_id: previewId1,
    }),
    place_order: async ({ confirmation_id }: { confirmation_id: string }) => {
      submittedIds.push(confirmation_id);
      if (submittedIds.length === 1) {
        return {
          status: "additional_confirmation_required" as const,
          confirmation_id: previewId2,
          total: 2400,
          expires_at: futureIso(),
        };
      }
      return {
        order_id: orderId,
        status: "PLACED" as const,
        total: 2400,
        eta_minutes: 30,
        can_cancel: true,
      };
    },
  };

  const preview = await run(
    [{ role: "user", content: "Checkout" }],
    { decide: async () => ({ action: "preview_order" }), tools },
    signal,
    threadId,
  );
  assert.match(preview.text, /two separate approvals/i);
  assert.ok(!preview.text.includes(previewId1));

  const firstApproval = await run(
    [{ role: "user", content: "Yes" }],
    { decide: async () => ({ action: "confirm_pending" }), tools },
    signal,
    threadId,
  );
  assert.deepEqual(submittedIds, [previewId1]);
  assert.match(firstApproval.text, /Second approval required/);
  assert.ok(!firstApproval.text.includes(previewId2));

  const secondApproval = await run(
    [{ role: "user", content: "Yes" }],
    { decide: async () => ({ action: "confirm_pending" }), tools },
    signal,
    threadId,
  );
  assert.deepEqual(submittedIds, [previewId1, previewId2]);
  assert.match(secondApproval.text, /Order placed!/);
});

test("restaurant switch requires explicit user approval before retrying add_to_cart", async () => {
  const run = createGenieTurn(new MemorySaver());
  const threadId = "thread-switch-approval";
  const calls: unknown[] = [];
  const tools = {
    ...baseTools(),
    add_to_cart: async (input: { allow_restaurant_switch?: true }) => {
      calls.push(input);
      if (!input.allow_restaurant_switch) {
        return {
          isError: true,
          content: [{ type: "text", text: "Switch restaurants?" }],
          _meta: {
            "twiggy/cart_error": {
              code: "restaurant_switch_required",
              message: "This will replace your cart from another restaurant.",
            },
          },
        };
      }
      return makeCart(400, 1, 2);
    },
  };

  const prompt = await run(
    [{ role: "user", content: "Add D0002" }],
    {
      decide: async () => ({
        action: "add_to_cart",
        dish_id: "D0002",
        position: null,
        quantity: 1,
      }),
      tools,
    },
    signal,
    threadId,
  );
  assert.match(prompt.text, /Reply "yes" to approve/);
  assert.equal(calls.length, 1);

  const confirmed = await run(
    [{ role: "user", content: "Yes" }],
    { decide: async () => ({ action: "confirm_pending" }), tools },
    signal,
    threadId,
  );
  assert.equal(calls.length, 2);
  assert.equal(
    (calls[1] as { allow_restaurant_switch?: boolean }).allow_restaurant_switch,
    true,
  );
  assert.match(confirmed.text, /Updated your cart/);
});

test("a mistaken model confirmation cannot approve a refusal or conditional reply", async () => {
  const run = createGenieTurn(new MemorySaver());
  let placements = 0;
  const tools = {
    ...baseTools(),
    place_order: async () => {
      placements++;
      return {
        order_id: orderId,
        status: "PLACED" as const,
        total: 800,
        eta_minutes: 25,
        can_cancel: true,
      };
    },
  };
  for (const reply of [
    "No",
    "Yes, but change it to one",
    "What if I say yes?",
    "Wait",
  ]) {
    const threadId = crypto.randomUUID();
    await run(
      [{ role: "user", content: "Checkout" }],
      { decide: async () => ({ action: "preview_order" }), tools },
      signal,
      threadId,
    );
    for (const content of [reply, "Yes"]) {
      await run(
        [{ role: "user", content }],
        { decide: async () => ({ action: "confirm_pending" }), tools },
        signal,
        threadId,
      );
      assert.equal(placements, 0);
    }
  }
});

test("a descriptive swap reads one cart and one targeted menu, without writing", async () => {
  const calls: string[] = [];
  const tools = {
    ...baseTools(),
    view_cart: async () => {
      calls.push("cart");
      return makeCart(400);
    },
    get_menu: async (input: unknown) => {
      calls.push("menu");
      assert.deepEqual(input, {
        restaurant_id: "R001",
        reference_dish_id: "D0002",
        milder: true,
      });
      const { dishes, ...restaurant } = (await baseTools().search_restaurants())
        .restaurants[0];
      return {
        mode: "targeted",
        restaurant: { ...restaurant, is_open: true },
        dishes: [{ ...dishes[0], eligible: true, exclusion_reasons: [] }],
      };
    },
    update_cart: async () => assert.fail("unexpected swap"),
  };
  const turn = await createGenieTurn()(
    [{ role: "user", content: "Swap it for something less spicy" }],
    {
      tools,
      decide: async () => ({
        action: "find_substitute",
        dish_id: null,
        milder: true,
        max_dish_price_inr: null,
        dish_query: null,
        heat: null,
        sort_by: null,
        input: null,
      }),
    },
    signal,
  );
  assert.deepEqual(calls, ["cart", "menu"]);
  assert.match(turn.text, /Margherita.*₹300.*25 min.*1\/5.*dairy/);
  assert.doesNotMatch(turn.text, /Veg Pizza/);
  assert.match(turn.text, /replace/i);
});

test("make it two clarifies when fresh or ambiguous and sets absolute qty 2 for a single cart item", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);

  // 1. Fresh standalone clarification: zero tool calls, single question, persisted pending topic.
  const freshThread = "thread-make-two-fresh";
  const freshCalls: string[] = [];
  const freshReply = await run(
    [{ role: "user", content: "Make it two" }],
    {
      decide: async () => ({ action: "clarify", topic: "reference" }),
      tools: {
        ...baseTools(),
        view_cart: async () => {
          freshCalls.push("view_cart");
          return makeCart(0, 0, 0);
        },
        update_cart: async () => {
          freshCalls.push("update_cart");
          return makeCart(800, 2, 2);
        },
      },
    },
    signal,
    freshThread,
  );
  assert.deepEqual(freshCalls, []);
  assert.equal((freshReply.text.match(/\?/g) ?? []).length, 1);
  const freshStored = await saver.getTuple({
    configurable: { thread_id: freshThread },
  });
  assert.equal(
    (freshStored?.checkpoint.channel_values.thread as { pending: string })
      .pending,
    "reference",
  );

  // 2. Empty cart defensive update_cart path: reads cart, zero writes, asks one question.
  const emptyThread = "thread-make-two-empty";
  const emptyCalls: string[] = [];
  const emptyReply = await run(
    [{ role: "user", content: "Make it two" }],
    {
      decide: async () => ({
        action: "update_cart",
        operation: "set_quantity",
        dish_id: null,
        position: null,
        replacement_dish_id: null,
        replacement_position: null,
        quantity: 2,
      }),
      tools: {
        ...baseTools(),
        view_cart: async () => {
          emptyCalls.push("view_cart");
          return {
            restaurant: null,
            items: [],
            total: 0,
            eta_minutes: null,
            revision: 1,
            warnings: [],
            can_checkout: false,
          };
        },
        update_cart: async () => {
          emptyCalls.push("update_cart");
          return makeCart(800, 2, 2);
        },
      },
    },
    signal,
    emptyThread,
  );
  assert.deepEqual(emptyCalls, ["view_cart"]);
  assert.equal((emptyReply.text.match(/\?/g) ?? []).length, 1);
  const emptyStored = await saver.getTuple({
    configurable: { thread_id: emptyThread },
  });
  assert.equal(
    (emptyStored?.checkpoint.channel_values.thread as { pending: string })
      .pending,
    "reference",
  );

  // 3. Single cart item: reads cart then sets absolute quantity 2 and persists cart topic.
  const singleThread = "thread-make-two-single";
  const singleCalls: Array<{ name: string; input?: unknown }> = [];
  const singleReply = await run(
    [{ role: "user", content: "Make it two" }],
    {
      decide: async () => ({
        action: "update_cart",
        operation: "set_quantity",
        dish_id: null,
        position: null,
        replacement_dish_id: null,
        replacement_position: null,
        quantity: 2,
      }),
      tools: {
        ...baseTools(),
        view_cart: async () => {
          singleCalls.push({ name: "view_cart" });
          return makeCart(400, 1, 1);
        },
        update_cart: async (input) => {
          singleCalls.push({ name: "update_cart", input });
          assert.equal(input.action, "set_quantity");
          assert.equal(input.dish_id, "D0002");
          assert.equal(input.quantity, 2);
          return makeCart(800, 2, 2);
        },
      },
    },
    signal,
    singleThread,
  );
  assert.deepEqual(
    singleCalls.map((call) => call.name),
    ["view_cart", "update_cart"],
  );
  assert.match(singleReply.text, /2 × Veg Pizza[\s\S]*₹800/);
  const singleStored = await saver.getTuple({
    configurable: { thread_id: singleThread },
  });
  const singleState = singleStored?.checkpoint.channel_values.thread as {
    topic: string | null;
    pending: string | null;
    pendingApproval: unknown;
  };
  assert.equal(singleState.topic, "cart");
  assert.equal(singleState.pending, null);
  assert.equal(singleState.pendingApproval, null);

  // 4. Multiple ambiguous cart items: reads cart, asks one question, zero writes.
  const multiThread = "thread-make-two-multi";
  const multiCalls: string[] = [];
  const multiReply = await run(
    [{ role: "user", content: "Make it two" }],
    {
      decide: async () => ({
        action: "update_cart",
        operation: "set_quantity",
        dish_id: null,
        position: null,
        replacement_dish_id: null,
        replacement_position: null,
        quantity: 2,
      }),
      tools: {
        ...baseTools(),
        view_cart: async () => {
          multiCalls.push("view_cart");
          return {
            restaurant: { id: "R001", name: "Crust Corner" },
            items: [
              {
                dish_id: "D0001",
                name: "Margherita",
                quantity: 1,
                unit_price: 300,
              },
              {
                dish_id: "D0002",
                name: "Veg Pizza",
                quantity: 1,
                unit_price: 400,
              },
            ],
            total: 700,
            eta_minutes: 25,
            revision: 2,
            warnings: [],
            can_checkout: true,
          };
        },
        update_cart: async () => {
          multiCalls.push("update_cart");
          return makeCart(800, 2, 3);
        },
      },
    },
    signal,
    multiThread,
  );
  assert.deepEqual(multiCalls, ["view_cart"]);
  assert.equal((multiReply.text.match(/\?/g) ?? []).length, 1);
  assert.match(multiReply.text, /Which item in your cart/);
  const multiStored = await saver.getTuple({
    configurable: { thread_id: multiThread },
  });
  assert.equal(
    (multiStored?.checkpoint.channel_values.thread as { pending: string })
      .pending,
    "reference",
  );
});

test("milder swap preserves active restrictions, requires explicit selection, inherits quantity, and leaves cart intact on impossible or failed swaps", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);
  const threadId = "thread-milder-swap";
  const events: Array<{ name: string; input: unknown }> = [];
  let cartState = makeCart(1200, 3, 2);
  let menuReturnsEmpty = false;
  let swapShouldFail = false;

  const tools = {
    ...baseTools(),
    search_restaurants: async (input: unknown) => {
      events.push({ name: "search_restaurants", input });
      return baseTools().search_restaurants();
    },
    view_cart: async () => {
      events.push({ name: "view_cart", input: {} });
      return cartState;
    },
    get_menu: async (input: unknown) => {
      events.push({ name: "get_menu", input });
      const { dishes, ...restaurant } = (await baseTools().search_restaurants())
        .restaurants[0];
      return {
        mode: "targeted" as const,
        restaurant: { ...restaurant, is_open: true },
        dishes: menuReturnsEmpty
          ? []
          : [{ ...dishes[0], eligible: true, exclusion_reasons: [] }],
      };
    },
    update_cart: async (input: {
      action: string;
      dish_id?: string;
      replacement_dish_id?: string;
      quantity?: number;
    }) => {
      events.push({ name: "update_cart", input });
      if (swapShouldFail) {
        return {
          isError: true,
          content: [{ type: "text", text: "Swap rejected by allergen check." }],
          _meta: {
            "twiggy/cart_error": {
              code: "constraint_violation",
              message: "Swap rejected by allergen check.",
            },
          },
        };
      }
      assert.equal(input.action, "swap");
      assert.equal(input.dish_id, "D0002");
      assert.equal(input.replacement_dish_id, "D0001");
      assert.equal(input.quantity, undefined);
      cartState = {
        restaurant: { id: "R001", name: "Crust Corner" },
        items: [
          {
            dish_id: "D0001",
            name: "Margherita",
            quantity: 3,
            unit_price: 300,
          },
        ],
        total: 900,
        eta_minutes: 25,
        revision: 3,
        warnings: [],
        can_checkout: true,
      };
      return cartState;
    },
  };

  // Seed active search restrictions (including min_spice/preferred_spice/query/limit to drop on milder swap).
  await run(
    [
      {
        role: "user",
        content: "Spicy veg pizza under 450 in 30 min no peanuts",
      },
    ],
    {
      tools,
      decide: async () => ({
        action: "search_restaurants",
        change: "new",
        max_dish_price_inr: 450,
        dish_query: "pizza",
        restaurant_name: null,
        heat: {
          user_phrase: "spicy",
          bounds: { min_spice: 4, preferred_spice: 4 },
        },
        sort_by: null,
        input: {
          dish_type: "veg",
          max_eta_minutes: 30,
          exclude_allergens: ["peanut"],
        },
      }),
    },
    signal,
    threadId,
  );

  // Ask for a milder substitute -> preserves hard restrictions, drops min_spice/preferred_spice/query/limit, no write.
  const suggested = await run(
    [{ role: "user", content: "Swap it for something less spicy" }],
    {
      tools,
      decide: async () => ({
        action: "find_substitute",
        dish_id: null,
        milder: true,
        max_dish_price_inr: null,
        dish_query: null,
        heat: null,
        sort_by: null,
        input: { exclude_allergens: ["soy"] },
      }),
    },
    signal,
    threadId,
  );
  assert.deepEqual(events.slice(1), [
    { name: "view_cart", input: {} },
    {
      name: "get_menu",
      input: {
        restaurant_id: "R001",
        reference_dish_id: "D0002",
        milder: true,
        max_total: 450,
        max_eta_minutes: 30,
        dish_type: "veg",
        exclude_allergens: ["peanut", "soy"],
      },
    },
  ]);
  assert.match(suggested.text, /Margherita/);
  assert.match(suggested.text, /cart is unchanged/i);

  // Bare "Yes" before selecting a replacement must NOT mutate the cart.
  const prematureYes = await run(
    [{ role: "user", content: "Yes" }],
    { tools, decide: async () => ({ action: "confirm_pending" }) },
    signal,
    threadId,
  );
  assert.match(prematureYes.text, /nothing waiting for confirmation/i);
  assert.equal(
    events.filter((event) => event.name === "update_cart").length,
    0,
  );

  // Failed swap reports rejection with no false success claim and preserves cart.
  swapShouldFail = true;
  const failedSwap = await run(
    [{ role: "user", content: "Swap it for the first one" }],
    {
      tools,
      decide: async () => ({
        action: "update_cart",
        operation: "swap",
        dish_id: null,
        position: null,
        replacement_dish_id: null,
        replacement_position: 1,
        quantity: null,
      }),
    },
    signal,
    threadId,
  );
  assert.match(failedSwap.text, /Swap rejected by allergen check/);
  assert.doesNotMatch(failedSwap.text, /Updated your cart/i);
  assert.equal(cartState.items[0]!.dish_id, "D0002");

  // Successful selection omits quantity so server inherits the source quantity (3).
  swapShouldFail = false;
  const swapped = await run(
    [{ role: "user", content: "Swap it for the first one" }],
    {
      tools,
      decide: async () => ({
        action: "update_cart",
        operation: "swap",
        dish_id: null,
        position: null,
        replacement_dish_id: null,
        replacement_position: 1,
        quantity: null,
      }),
    },
    signal,
    threadId,
  );
  assert.match(swapped.text, /3 × Margherita[\s\S]*₹900/);
  assert.equal(cartState.items[0]!.dish_id, "D0001");
  assert.equal(cartState.items[0]!.quantity, 3);

  // Impossible swap (zero eligible milder options) clears displayed choices and leaves cart unchanged.
  menuReturnsEmpty = true;
  const impossible = await run(
    [{ role: "user", content: "Swap it for something even less spicy" }],
    {
      tools,
      decide: async () => ({
        action: "find_substitute",
        dish_id: null,
        milder: true,
        max_dish_price_inr: null,
        dish_query: null,
        heat: null,
        sort_by: null,
        input: null,
      }),
    },
    signal,
    threadId,
  );
  assert.match(impossible.text, /couldn't find an eligible match/i);
  assert.equal(cartState.items[0]!.dish_id, "D0001");
  const storedAfterEmpty = await saver.getTuple({
    configurable: { thread_id: threadId },
  });
  assert.deepEqual(
    (
      storedAfterEmpty?.checkpoint.channel_values.thread as {
        displayed: unknown[];
      }
    ).displayed,
    [],
  );

  // Ambiguous multi-item cart asks which item to replace and sets pending="reference".
  const multiThread = "thread-milder-multi";
  const multiCalls: string[] = [];
  const multiAsk = await run(
    [{ role: "user", content: "Swap it for something less spicy" }],
    {
      tools: {
        ...tools,
        view_cart: async () => {
          multiCalls.push("view_cart");
          return {
            restaurant: { id: "R001", name: "Crust Corner" },
            items: [
              {
                dish_id: "D0001",
                name: "Margherita",
                quantity: 1,
                unit_price: 300,
              },
              {
                dish_id: "D0002",
                name: "Veg Pizza",
                quantity: 1,
                unit_price: 400,
              },
            ],
            total: 700,
            eta_minutes: 25,
            revision: 2,
            warnings: [],
            can_checkout: true,
          };
        },
        get_menu: async () => {
          multiCalls.push("get_menu");
          return assert.fail("Unexpected get_menu");
        },
      },
      decide: async () => ({
        action: "find_substitute",
        dish_id: null,
        milder: true,
        max_dish_price_inr: null,
        dish_query: null,
        heat: null,
        sort_by: null,
        input: null,
      }),
    },
    signal,
    multiThread,
  );
  assert.deepEqual(multiCalls, ["view_cart"]);
  assert.match(
    multiAsk.text,
    /Which item in your cart would you like to replace\?/,
  );
  const multiStored = await saver.getTuple({
    configurable: { thread_id: multiThread },
  });
  assert.equal(
    (multiStored?.checkpoint.channel_values.thread as { pending: string })
      .pending,
    "reference",
  );
});

test("budget refinement followed by stricter ETA runs fresh searches, retains restrictions, and never invents matches", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);
  const threadId = "thread-budget-eta-refine";
  const searches: unknown[] = [];
  const tools = {
    ...baseTools(),
    search_restaurants: async (input: unknown) => {
      searches.push(input);
      if (searches.length < 3) return baseTools().search_restaurants();
      return {
        restaurants: [],
        required_changes: { max_total: 280, max_eta_minutes: 25 },
      };
    },
  };

  await run(
    [{ role: "user", content: "Spicy veg under 300 no peanuts" }],
    {
      tools,
      decide: async () => ({
        action: "search_restaurants",
        change: "new",
        max_dish_price_inr: 300,
        dish_query: null,
        restaurant_name: null,
        heat: { user_phrase: "spicy", bounds: { min_spice: 4 } },
        sort_by: null,
        input: { dish_type: "veg", exclude_allergens: ["peanut"] },
      }),
    },
    signal,
    threadId,
  );

  await run(
    [{ role: "user", content: "Under 250" }],
    {
      tools,
      decide: async () => ({
        action: "search_restaurants",
        change: "refine",
        max_dish_price_inr: 250,
        dish_query: null,
        restaurant_name: null,
        heat: null,
        sort_by: null,
        input: null,
      }),
    },
    signal,
    threadId,
  );

  const empty = await run(
    [{ role: "user", content: "Within 20 minutes" }],
    {
      tools,
      decide: async () => ({
        action: "search_restaurants",
        change: "refine",
        max_dish_price_inr: null,
        dish_query: null,
        restaurant_name: null,
        heat: null,
        sort_by: null,
        input: { max_eta_minutes: 20 },
      }),
    },
    signal,
    threadId,
  );

  assert.deepEqual(searches, [
    {
      min_spice: 4,
      max_total: 300,
      dish_type: "veg",
      exclude_allergens: ["peanut"],
    },
    {
      min_spice: 4,
      max_total: 250,
      dish_type: "veg",
      exclude_allergens: ["peanut"],
    },
    {
      min_spice: 4,
      max_total: 250,
      max_eta_minutes: 20,
      dish_type: "veg",
      exclude_allergens: ["peanut"],
    },
  ]);
  assert.match(empty.text, /couldn't find an eligible match/i);
  assert.match(empty.text, /₹280 per serving and 25 min for delivery/);
  assert.doesNotMatch(empty.text, /Margherita|Veg Pizza/);
  const stored = await saver.getTuple({
    configurable: { thread_id: threadId },
  });
  const thread = stored?.checkpoint.channel_values.thread as {
    search: unknown;
    displayed: unknown[];
  };
  assert.deepEqual(thread.search, searches[2]);
  assert.deepEqual(thread.displayed, []);
});

test("rejected add, swap, and place_order never claim success and redact echoed UUIDs", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);
  const threadId = "thread-rejected-writes";
  const tools = {
    ...baseTools(),
    add_to_cart: async () => ({
      isError: true,
      content: [
        { type: "text", text: `Restaurant closed for preview ${previewId1}.` },
      ],
    }),
    update_cart: async () => ({
      isError: true,
      content: [{ type: "text", text: "Dish exceeds your ₹300 order cap." }],
    }),
    place_order: async () => ({
      isError: true,
      content: [
        {
          type: "text",
          text: `Confirmation ${previewId1} is stale. Request a fresh preview.`,
        },
      ],
    }),
  };

  const badAdd = await run(
    [{ role: "user", content: "Add D0002" }],
    {
      tools,
      decide: async () => ({
        action: "add_to_cart",
        dish_id: "D0002",
        position: null,
        quantity: 1,
      }),
    },
    signal,
    threadId,
  );
  assert.match(badAdd.text, /Restaurant closed/);
  assert.ok(!badAdd.text.includes(previewId1));
  assert.match(badAdd.text, /\[redacted\]/);
  assert.doesNotMatch(badAdd.text, /Updated your cart/i);

  const badSwap = await run(
    [{ role: "user", content: "Swap D0002 for D0001" }],
    {
      tools,
      decide: async () => ({
        action: "update_cart",
        operation: "swap",
        dish_id: "D0002",
        position: null,
        replacement_dish_id: "D0001",
        replacement_position: null,
        quantity: null,
      }),
    },
    signal,
    threadId,
  );
  assert.match(badSwap.text, /exceeds your ₹300 order cap/);
  assert.doesNotMatch(badSwap.text, /Updated your cart/i);

  await run(
    [{ role: "user", content: "Preview my order" }],
    { tools, decide: async () => ({ action: "preview_order" }) },
    signal,
    threadId,
  );
  const badPlace = await run(
    [{ role: "user", content: "Yes" }],
    { tools, decide: async () => ({ action: "confirm_pending" }) },
    signal,
    threadId,
  );
  assert.match(badPlace.text, /is stale\. Request a fresh preview/);
  assert.ok(!badPlace.text.includes(previewId1));
  assert.match(badPlace.text, /\[redacted\]/);
  assert.doesNotMatch(badPlace.text, /Order placed!/i);
  const stored = await saver.getTuple({
    configurable: { thread_id: threadId },
  });
  assert.equal(
    (stored?.checkpoint.channel_values.thread as { pendingApproval: unknown })
      .pendingApproval,
    null,
  );
});

test("decline, stale preview after edit, and expired approval block placement", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);
  let placements = 0;
  let expiresAt = futureIso();
  const tools = {
    ...baseTools(),
    preview_order: async () => ({
      restaurant: { id: "R001", name: "Crust Corner" },
      items: [
        { dish_id: "D0002", name: "Veg Pizza", quantity: 2, unit_price: 400 },
      ],
      total: 800,
      eta_minutes: 25,
      revision: 2,
      delivery_address_summary: "Bengaluru",
      expires_at: expiresAt,
      double_confirmation_required: false,
      confirmation_id: previewId1,
    }),
    place_order: async () => {
      placements++;
      return {
        order_id: orderId,
        status: "PLACED" as const,
        total: 800,
        eta_minutes: 25,
        can_cancel: true,
      };
    },
  };

  // 1. Decline clears pendingApproval and blocks a later "Yes".
  const declineThread = "thread-decline-preview";
  await run(
    [{ role: "user", content: "Preview" }],
    { tools, decide: async () => ({ action: "preview_order" }) },
    signal,
    declineThread,
  );
  const declined = await run(
    [{ role: "user", content: "No" }],
    { tools, decide: async () => ({ action: "decline_pending" }) },
    signal,
    declineThread,
  );
  assert.match(declined.text, /Nothing was changed/);
  const afterDeclineYes = await run(
    [{ role: "user", content: "Yes" }],
    { tools, decide: async () => ({ action: "confirm_pending" }) },
    signal,
    declineThread,
  );
  assert.match(afterDeclineYes.text, /nothing waiting for confirmation/i);
  assert.equal(placements, 0);

  // 2. Editing the cart invalidates the preview in thread state.
  const staleThread = "thread-stale-preview";
  await run(
    [{ role: "user", content: "Preview" }],
    { tools, decide: async () => ({ action: "preview_order" }) },
    signal,
    staleThread,
  );
  await run(
    [{ role: "user", content: "Change it to two" }],
    {
      tools,
      decide: async () => ({
        action: "update_cart",
        operation: "set_quantity",
        dish_id: "D0002",
        position: null,
        replacement_dish_id: null,
        replacement_position: null,
        quantity: 2,
      }),
    },
    signal,
    staleThread,
  );
  const staleYes = await run(
    [{ role: "user", content: "Yes" }],
    { tools, decide: async () => ({ action: "confirm_pending" }) },
    signal,
    staleThread,
  );
  assert.match(staleYes.text, /nothing waiting for confirmation/i);
  assert.equal(placements, 0);

  // 3. Expired preview is rejected before calling place_order.
  expiresAt = new Date(Date.now() - 1_000).toISOString();
  const expiredThread = "thread-expired-preview";
  await run(
    [{ role: "user", content: "Preview" }],
    { tools, decide: async () => ({ action: "preview_order" }) },
    signal,
    expiredThread,
  );
  const expiredYes = await run(
    [{ role: "user", content: "Yes" }],
    { tools, decide: async () => ({ action: "confirm_pending" }) },
    signal,
    expiredThread,
  );
  assert.match(expiredYes.text, /expired/i);
  assert.equal(placements, 0);
  const expiredStored = await saver.getTuple({
    configurable: { thread_id: expiredThread },
  });
  assert.equal(
    (
      expiredStored?.checkpoint.channel_values.thread as {
        pendingApproval: unknown;
      }
    ).pendingApproval,
    null,
  );
});

test("₹2,000 places with one approval and ₹2,001 requires two approvals (with stage-2 decline safety)", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);

  // Exact ₹2,000 boundary -> 1 approval.
  const exact2000Calls: string[] = [];
  const exact2000Tools = {
    ...baseTools(),
    preview_order: async () => ({
      restaurant: { id: "R001", name: "Crust Corner" },
      items: [
        { dish_id: "D0002", name: "Veg Pizza", quantity: 5, unit_price: 400 },
      ],
      total: 2000,
      eta_minutes: 30,
      revision: 3,
      delivery_address_summary: "Bengaluru",
      expires_at: futureIso(),
      double_confirmation_required: false,
      confirmation_id: previewId1,
    }),
    place_order: async ({ confirmation_id }: { confirmation_id: string }) => {
      exact2000Calls.push(confirmation_id);
      return {
        order_id: orderId,
        status: "PLACED" as const,
        total: 2000,
        eta_minutes: 30,
        can_cancel: true,
      };
    },
  };
  const thread2000 = "thread-exact-2000";
  const p2000 = await run(
    [{ role: "user", content: "Checkout" }],
    {
      tools: exact2000Tools,
      decide: async () => ({ action: "preview_order" }),
    },
    signal,
    thread2000,
  );
  assert.doesNotMatch(p2000.text, /two separate approvals/i);
  assert.ok(!p2000.text.includes(previewId1));
  const placed2000 = await run(
    [{ role: "user", content: "Yes" }],
    {
      tools: exact2000Tools,
      decide: async () => ({ action: "confirm_pending" }),
    },
    signal,
    thread2000,
  );
  assert.deepEqual(exact2000Calls, [previewId1]);
  assert.match(placed2000.text, /Order placed! Total ₹2000/);

  // Exact ₹2,001 boundary -> 2 approvals, plus declining stage 2 places zero orders.
  const exact2001Calls: string[] = [];
  const exact2001Tools = {
    ...baseTools(),
    preview_order: async () => ({
      restaurant: { id: "R001", name: "Crust Corner" },
      items: [
        { dish_id: "D0002", name: "Veg Pizza", quantity: 1, unit_price: 2001 },
      ],
      total: 2001,
      eta_minutes: 30,
      revision: 4,
      delivery_address_summary: "Bengaluru",
      expires_at: futureIso(),
      double_confirmation_required: true,
      confirmation_id: previewId1,
    }),
    place_order: async ({ confirmation_id }: { confirmation_id: string }) => {
      exact2001Calls.push(confirmation_id);
      if (confirmation_id === previewId1) {
        return {
          status: "additional_confirmation_required" as const,
          confirmation_id: previewId2,
          total: 2001,
          expires_at: futureIso(),
        };
      }
      return {
        order_id: orderId,
        status: "PLACED" as const,
        total: 2001,
        eta_minutes: 30,
        can_cancel: true,
      };
    },
  };
  const thread2001Decline = "thread-exact-2001-decline";
  await run(
    [{ role: "user", content: "Checkout" }],
    {
      tools: exact2001Tools,
      decide: async () => ({ action: "preview_order" }),
    },
    signal,
    thread2001Decline,
  );
  const stage1 = await run(
    [{ role: "user", content: "Yes" }],
    {
      tools: exact2001Tools,
      decide: async () => ({ action: "confirm_pending" }),
    },
    signal,
    thread2001Decline,
  );
  assert.match(stage1.text, /Second approval required for your ₹2001 order/);
  assert.ok(!stage1.text.includes(previewId1));
  assert.ok(!stage1.text.includes(previewId2));
  assert.deepEqual(exact2001Calls, [previewId1]);

  const declineStage2 = await run(
    [{ role: "user", content: "No" }],
    {
      tools: exact2001Tools,
      decide: async () => ({ action: "decline_pending" }),
    },
    signal,
    thread2001Decline,
  );
  assert.match(declineStage2.text, /Nothing was changed/);
  assert.deepEqual(exact2001Calls, [previewId1]);

  // Complete ₹2,001 flow with two explicit approvals.
  exact2001Calls.length = 0;
  const thread2001Place = "thread-exact-2001-place";
  await run(
    [{ role: "user", content: "Checkout" }],
    {
      tools: exact2001Tools,
      decide: async () => ({ action: "preview_order" }),
    },
    signal,
    thread2001Place,
  );
  await run(
    [{ role: "user", content: "Yes" }],
    {
      tools: exact2001Tools,
      decide: async () => ({ action: "confirm_pending" }),
    },
    signal,
    thread2001Place,
  );
  const stage2 = await run(
    [{ role: "user", content: "Yes" }],
    {
      tools: exact2001Tools,
      decide: async () => ({ action: "confirm_pending" }),
    },
    signal,
    thread2001Place,
  );
  assert.deepEqual(exact2001Calls, [previewId1, previewId2]);
  assert.match(stage2.text, /Order placed! Total ₹2001/);
});

test("interruption before a write leaves approval pending without placing an order", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);
  const threadId = "thread-abort-before-write";
  let placements = 0;
  const tools = {
    ...baseTools(),
    place_order: async () => {
      placements++;
      return {
        order_id: orderId,
        status: "PLACED" as const,
        total: 800,
        eta_minutes: 25,
        can_cancel: true,
      };
    },
  };

  await run(
    [{ role: "user", content: "Checkout" }],
    { tools, decide: async () => ({ action: "preview_order" }) },
    signal,
    threadId,
  );

  const aborted = new AbortController();
  await assert.rejects(
    run(
      [{ role: "user", content: "Yes" }],
      {
        tools,
        decide: async () => {
          aborted.abort();
          return { action: "confirm_pending" };
        },
      },
      aborted.signal,
      threadId,
    ),
  );
  assert.equal(placements, 0);

  const stored = await saver.getTuple({
    configurable: { thread_id: threadId },
  });
  assert.equal(
    (
      stored?.checkpoint.channel_values.thread as {
        pendingApproval: { kind: string };
      }
    ).pendingApproval.kind,
    "order_preview",
  );

  const afterAbortYes = await run(
    [{ role: "user", content: "Yes" }],
    { tools, decide: async () => ({ action: "confirm_pending" }) },
    signal,
    threadId,
  );
  assert.match(afterAbortYes.text, /Order placed/);
  assert.equal(placements, 1);
});

test("uncertain writes reconcile authoritative state without retrying or duplicating orders", async () => {
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);

  // 1. place_order throws after committing -> reconciles get_order_history, sets lastOrderId, never retries.
  const placedEvents: string[] = [];
  let placeAttempts = 0;
  const landedTools = {
    ...baseTools(),
    place_order: async () => {
      placedEvents.push("place_order");
      placeAttempts++;
      throw new Error("socket hang up");
    },
    get_order_history: async () => {
      placedEvents.push("get_order_history");
      return {
        orders: [
          {
            order_id: orderId,
            placed_at: new Date().toISOString(),
            restaurant: { id: "R001", name: "Crust Corner" },
            items: [
              {
                dish_id: "D0002",
                name: "Veg Pizza",
                quantity: 2,
                unit_price: 400,
              },
            ],
            total: 800,
            status: "PLACED" as const,
          },
        ],
      };
    },
  };
  const landedThread = "thread-uncertain-place-landed";
  await run(
    [{ role: "user", content: "Checkout" }],
    { tools: landedTools, decide: async () => ({ action: "preview_order" }) },
    signal,
    landedThread,
  );
  const reconciled = await run(
    [{ role: "user", content: "Yes" }],
    { tools: landedTools, decide: async () => ({ action: "confirm_pending" }) },
    signal,
    landedThread,
  );
  assert.deepEqual(placedEvents, ["place_order", "get_order_history"]);
  assert.equal(placeAttempts, 1);
  assert.match(reconciled.text, /appears to be placed/i);
  assert.match(reconciled.text, /did not retry/i);
  const landedStored = await saver.getTuple({
    configurable: { thread_id: landedThread },
  });
  const landedState = landedStored?.checkpoint.channel_values.thread as {
    pendingApproval: unknown;
    lastOrderId: string | null;
  };
  assert.equal(landedState.pendingApproval, null);
  assert.equal(landedState.lastOrderId, orderId);

  // Subsequent "Yes" cannot place a duplicate order.
  await run(
    [{ role: "user", content: "Yes" }],
    { tools: landedTools, decide: async () => ({ action: "confirm_pending" }) },
    signal,
    landedThread,
  );
  assert.equal(placeAttempts, 1);

  // 2. place_order throws and order is not in history -> clears approval and instructs manual check.
  let missingAttempts = 0;
  const missingTools = {
    ...baseTools(),
    place_order: async () => {
      missingAttempts++;
      throw new Error("timeout");
    },
    get_order_history: async () => ({ orders: [] }),
  };
  const missingThread = "thread-uncertain-place-missing";
  await run(
    [{ role: "user", content: "Checkout" }],
    { tools: missingTools, decide: async () => ({ action: "preview_order" }) },
    signal,
    missingThread,
  );
  const unknownOutcome = await run(
    [{ role: "user", content: "Yes" }],
    {
      tools: missingTools,
      decide: async () => ({ action: "confirm_pending" }),
    },
    signal,
    missingThread,
  );
  assert.equal(missingAttempts, 1);
  assert.match(
    unknownOutcome.text,
    /couldn't confirm whether your order was placed/i,
  );
  assert.match(unknownOutcome.text, /didn't retry/i);

  // 3. Uncertain cart write reconciles via view_cart without retrying.
  const cartEvents: string[] = [];
  const uncertainCartTools = {
    ...baseTools(),
    add_to_cart: async () => {
      cartEvents.push("add_to_cart");
      throw new Error("connection reset");
    },
    view_cart: async () => {
      cartEvents.push("view_cart");
      return makeCart(400, 1, 1);
    },
  };
  const cartReply = await run(
    [{ role: "user", content: "Add D0002" }],
    {
      tools: uncertainCartTools,
      decide: async () => ({
        action: "add_to_cart",
        dish_id: "D0002",
        position: null,
        quantity: 1,
      }),
    },
    signal,
    "thread-uncertain-cart",
  );
  assert.deepEqual(cartEvents, ["add_to_cart", "view_cart"]);
  assert.match(
    cartReply.text,
    /checked your current cart instead and did not retry/i,
  );
  assert.match(cartReply.text, /Veg Pizza/);
});

test("Genie asks before using an invented add or replacement ID", async () => {
  const run = createGenieTurn();
  const calls: string[] = [];
  const tools = {
    ...baseTools(),
    add_to_cart: async () => {
      calls.push("add");
      return makeCart(400);
    },
    update_cart: async () => {
      calls.push("swap");
      return makeCart(400);
    },
  };
  for (const decision of [
    { action: "add_to_cart", dish_id: "D0001", position: null, quantity: 1 },
    {
      action: "update_cart",
      operation: "swap",
      dish_id: null,
      position: null,
      replacement_dish_id: "D0001",
      replacement_position: null,
      quantity: null,
    },
  ]) {
    const reply = await run(
      [{ role: "user", content: "Use the first option" }],
      { tools, decide: async () => decision },
      signal,
    );
    assert.match(reply.text, /\?/);
  }
  assert.deepEqual(calls, []);
});

async function checkBudgetApproval(
  saver: BaseCheckpointSaver,
  reopen: () => Promise<BaseCheckpointSaver>,
) {
  const run = createGenieTurn(saver);
  const threadId = `thread-budget-yes-ack:${crypto.randomUUID()}`;
  const updateCalls: Array<Record<string, unknown>> = [];
  const tools = {
    ...baseTools(),
    view_cart: async () => makeCart(343, 1, 1),
    update_cart: async (input: unknown) => {
      const args = input as Record<string, unknown>;
      updateCalls.push(args);
      if (!args.allow_budget_overrun) {
        return {
          isError: true,
          content: [{ type: "text", text: "Budget exceeded." }],
          _meta: {
            "twiggy/cart_error": {
              code: "budget_approval_required",
              message:
                "The cart exceeds your default budget. Approve the higher total to continue.",
            },
          },
        };
      }
      return makeCart(686, 2, 2);
    },
  };

  const first = await run(
    [{ role: "user", content: "Make it two." }],
    {
      tools,
      decide: async () => ({
        action: "update_cart",
        operation: "set_quantity",
        quantity: 2,
      }),
    },
    signal,
    threadId,
  );
  assert.match(first.text, /exceeds your default budget/i);

  const reload = createGenieTurn(await reopen());
  await assert.rejects(
    reload(
      [{ role: "user", content: "yes" }],
      { tools, decide: async () => ({ action: "invalid_decision" }) },
      signal,
      threadId,
    ),
  );
  assert.equal(updateCalls.length, 1);

  const confirmed = await reload(
    [{ role: "user", content: "yes" }],
    { tools, decide: async () => ({ action: "acknowledge" }) },
    signal,
    threadId,
  );
  assert.equal(updateCalls.length, 2);
  assert.equal(updateCalls[1]?.allow_budget_overrun, true);
  assert.match(confirmed.text, /₹686/);
}

test("exact yes approves a checkpointed budget overrun after a failed decision", async () => {
  const saver = new MemorySaver();
  await checkBudgetApproval(saver, async () => saver);
});

const checkpointTestUrl = process.env.TWIGGY_CHECKPOINT_TEST_URL;
test(
  "PostgresSaver persists a budget approval across connections and a failed decision",
  {
    skip:
      !checkpointTestUrl &&
      "Set TWIGGY_CHECKPOINT_TEST_URL to a disposable local PostgreSQL database",
  },
  async (t) => {
    const url = new URL(checkpointTestUrl!);
    assert.equal(
      url.hostname,
      "127.0.0.1",
      "Use a disposable loopback database",
    );
    // Exercise the production saver, schema, and exit durability without live credentials.
    const firstPool = new Pool({ connectionString: url.href });
    const nextPool = new Pool({ connectionString: url.href });
    let firstPoolClosed = false;
    t.after(async () => {
      if (!firstPoolClosed) await firstPool.end();
      await nextPool.end();
    });
    const first = new PostgresSaver(firstPool, undefined, {
      schema: checkpointSchema,
    });
    await first.setup();
    await checkBudgetApproval(first, async () => {
      await firstPool.end();
      firstPoolClosed = true;
      return new PostgresSaver(nextPool, undefined, {
        schema: checkpointSchema,
      });
    });
  },
);

test("option 1 after find_substitute swaps instead of adding", async () => {
  const run = createGenieTurn(new MemorySaver());
  const threadId = "thread-pending-swap-choice";
  const events: Array<{ tool: string; input: Record<string, unknown> }> = [];
  const tools = {
    ...baseTools(),
    view_cart: async () => ({
      restaurant: { id: "R001", name: "Chaat Hub 1" },
      items: [
        {
          dish_id: "D0001",
          name: "Mysore Masala Dosa",
          quantity: 2,
          unit_price: 343,
        },
      ],
      total: 686,
      eta_minutes: 35,
      revision: 2,
      warnings: [],
      can_checkout: true,
    }),
    get_menu: async () => ({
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
          id: "D0025",
          name: "Masala Dosa (Special)",
          price: 343,
          eta_minutes: 50,
          spice_level: 1,
          veg_type: "veg",
          jain_friendly: false,
          allergens: [],
          eligible: true,
          exclusion_reasons: [],
        },
      ],
    }),
    add_to_cart: async (input: unknown) => {
      events.push({
        tool: "add_to_cart",
        input: input as Record<string, unknown>,
      });
      return makeCart(1029, 3, 3);
    },
    update_cart: async (input: unknown) => {
      events.push({
        tool: "update_cart",
        input: input as Record<string, unknown>,
      });
      return {
        restaurant: { id: "R001", name: "Chaat Hub 1" },
        items: [
          {
            dish_id: "D0025",
            name: "Masala Dosa (Special)",
            quantity: 2,
            unit_price: 343,
          },
        ],
        total: 686,
        eta_minutes: 50,
        revision: 3,
        warnings: [],
        can_checkout: true,
      };
    },
  };

  const options = await run(
    [{ role: "user", content: "Swap it for something less spicy." }],
    {
      tools,
      decide: async () => ({
        action: "find_substitute",
        dish_id: null,
        milder: true,
        max_dish_price_inr: null,
        dish_query: null,
        heat: null,
        sort_by: null,
        input: null,
      }),
    },
    signal,
    threadId,
  );
  assert.match(options.text, /Which option should replace your item\?/i);

  const swapped = await run(
    [{ role: "user", content: "1" }],
    {
      tools,
      // Simulate the production bug where the model emits add_to_cart.
      decide: async () => ({
        action: "add_to_cart",
        dish_id: null,
        position: 1,
        quantity: 1,
      }),
    },
    signal,
    threadId,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0]?.tool, "update_cart");
  assert.equal(events[0]?.input.action, "swap");
  assert.equal(events[0]?.input.dish_id, "D0001");
  assert.equal(events[0]?.input.replacement_dish_id, "D0025");
  assert.match(swapped.text, /2 × Masala Dosa \(Special\)/);
  assert.match(swapped.text, /₹686/);
});

test("recentTurns keeps compact sanitized context capped to 2 exchanges", async () => {
  const { appendRecentTurn } = await import("../backend/genie/thread-state");
  let turns = appendRecentTurn(
    undefined,
    `Show me menu ${orderId}`,
    [
      "Here are 3 options from Chaat Hub 1:",
      "• Rasmalai · ₹126 · listed allergens: dairy, tree_nut",
      "Catalogue tags are not a medical guarantee.",
      "The cart is unchanged. Which option should replace your item?",
    ].join("\n"),
  );
  assert.equal(turns.length, 2);
  assert.ok(!JSON.stringify(turns).includes(orderId));
  assert.ok(!JSON.stringify(turns).includes("allergens"));
  assert.ok(!JSON.stringify(turns).includes("Rasmalai"));
  assert.match(turns[1]!.text, /Which option should replace your item\?/);

  turns = appendRecentTurn(turns, "1", "Updated your cart at Chaat Hub 1.");
  turns = appendRecentTurn(turns, "Preview", "Order preview for Chaat Hub 1.");
  assert.equal(turns.length, 4);
  assert.equal(turns[0]?.text, "1");
  assert.equal(turns[3]?.text, "Order preview for Chaat Hub 1.");
});
