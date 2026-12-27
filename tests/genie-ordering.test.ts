import assert from "node:assert/strict";
import { test } from "node:test";
import { MemorySaver } from "@langchain/langgraph";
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
        budget_cap_inr: 500,
        catalogue_query: "pizza",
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
      decide: async () => ({ action: "track_order", order_id: null }),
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
      decide: async () => ({ action: "cancel_order", order_id: null }),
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
      return {order_id:orderId,status:"PLACED" as const,total:800,eta_minutes:25,can_cancel:true};
    },
  };
  for (const reply of ["No", "Yes, but change it to one", "What if I say yes?", "Wait"]) {
    const threadId = crypto.randomUUID();
    await run([{role:"user",content:"Checkout"}],{decide:async()=>({action:"preview_order"}),tools},signal,threadId);
    for(const content of [reply,"Yes"]){
      await run([{role:"user",content}],{decide:async()=>({action:"confirm_pending"}),tools},signal,threadId);
      assert.equal(placements,0);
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
        input: {},
      }),
    },
    signal,
  );
  assert.deepEqual(calls, ["cart", "menu"]);
  assert.match(turn.text, /Margherita.*₹300.*25 min.*1\/5.*dairy/);
  assert.doesNotMatch(turn.text, /Veg Pizza/);
  assert.match(turn.text, /replace/i);
});
