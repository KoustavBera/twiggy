import assert from "node:assert/strict";
import { test } from "node:test";
import {
  genieChatSchema,
  toGenieMessages,
  resolveGenieMcpUrl,
} from "../backend/genie/chat-input";

const conversationId = "30aa2250-3bf0-42bf-a389-a034da18df87";

test("requires a UUID for the chat thread and rejects client-supplied state", () => {
  const messages = [{ role: "user", parts: [{ type: "text", text: "Hi" }] }];
  assert.ok(genieChatSchema.safeParse({ conversationId, messages }).success);
  assert.ok(!genieChatSchema.safeParse({ messages }).success);
  assert.ok(
    !genieChatSchema.safeParse({ conversationId: "other", messages }).success,
  );
  assert.ok(
    !genieChatSchema.safeParse({ conversationId, messages, state: {} }).success,
  );
});

test("a search refinement keeps omitted fields, replaces conflicting heat and removes only requested filters", async () => {
  const { applySearchChange } = await import("../backend/genie/thread-state");
  const previous = {
    min_spice: 4,
    max_total: 320,
    dish_type: "veg" as const,
    exclude_allergens: ["dairy" as const],
  };
  assert.deepEqual(
    applySearchChange(previous, "refine", ["max_total"], {
      max_spice: 2,
      exclude_allergens: ["peanut"],
    }),
    {
      max_spice: 2,
      dish_type: "veg",
      exclude_allergens: ["dairy", "peanut"],
    },
  );
  assert.deepEqual(applySearchChange(previous, "new", [], { query: "dosa" }), {
    query: "dosa",
  });
});

test("rejects client identity claims, system messages and unanswered tool history", () => {
  const message = {
    role: "user",
    parts: [{ type: "text", text: "Find dosa" }],
  };
  assert.equal(
    genieChatSchema.safeParse({
      conversationId,
      messages: [message],
      userId: "other",
    }).success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({
      conversationId,
      messages: [{ ...message, role: "system" }],
    }).success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({
      conversationId,
      messages: [{ ...message, role: "assistant" }],
    }).success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({
      conversationId,
      messages: [{ ...message, parts: [{ type: "tool-search_restaurants" }] }],
    }).success,
    false,
  );
});

test("drops client-provided tool frames and uses only text history", () => {
  const input = genieChatSchema.parse({
    conversationId,
    messages: [
      {
        role: "assistant",
        parts: [
          { type: "tool-search_restaurants", output: { fake: true } },
          { type: "text", text: "What cuisine?" },
        ],
      },
      { role: "user", parts: [{ type: "text", text: "South Indian" }] },
    ],
  });
  assert.deepEqual(toGenieMessages(input.messages), [
    { role: "assistant", content: "What cuisine?" },
    { role: "user", content: "South Indian" },
  ]);
});

test("normalizes configured MCP URLs and rejects unsafe origins", () => {
  assert.equal(
    resolveGenieMcpUrl({ MCP_BASE_URL: "https://example.com/" }),
    "https://example.com/mcp",
  );
  assert.equal(
    resolveGenieMcpUrl({
      GENIE_MCP_URL: "https://example.com/mcp",
      MCP_BASE_URL: "http://localhost:3000",
    }),
    "https://example.com/mcp",
  );
  assert.equal(
    resolveGenieMcpUrl({ VERCEL_PROJECT_PRODUCTION_URL: "example.vercel.app" }),
    "https://example.vercel.app/mcp",
  );
  for (const value of [
    "http://example.com",
    "https://user@example.com",
    "https://example.com/mcp?a=b",
    "https://example.com/elsewhere",
  ]) {
    assert.throws(() => resolveGenieMcpUrl({ GENIE_MCP_URL: value }));
  }
});

test("search trace shows structured constraints and excludes credentials and free text", async () => {
  const { searchTrace } = await import("../backend/contracts/search");
  assert.deepEqual(
    searchTrace({
      query: "private text",
      preference: "private",
      min_spice: 4,
      dish_type: "nonveg",
      max_total: 299,
    }),
    { min_spice: 4, dish_type: "nonveg", max_total: 299 },
  );
  assert.equal(searchTrace({ token: "secret" }), undefined);
});

test("Genie grounds its reply in one read and never presents a failed read as empty", async () => {
  const { createGenieTurn } = await import("../backend/genie/graph");
  const runGenieTurn = createGenieTurn();
  const signal = new AbortController().signal;
  const messages = [{ role: "user" as const, content: "Find spicy food" }];
  const calls: unknown[] = [];
  const runtime = {
    decide: async () => ({
      action: "search_restaurants",
      change: "new",
      budget_cap_inr: null,
      catalogue_query: null,
      sort_by: null,
      heat: { user_phrase: "spicy", bounds: { min_spice: 4 } },
      input: null,
    }),
    tools: {
      search_restaurants: async (input: unknown, actualSignal: AbortSignal) => {
        calls.push(input);
        assert.equal(actualSignal, signal);
        return {
          restaurants: [
            {
              id: "R123",
              name: "Test Kitchen",
              city: "Bengaluru",
              cuisine: "Indian",
              rating: 4,
              dishes: [
                {
                  id: "D0123",
                  name: "Pepper Dosa",
                  price: 150,
                  eta_minutes: 20,
                  spice_level: 4,
                  veg_type: "veg",
                  jain_friendly: false,
                  allergens: [],
                },
              ],
            },
          ],
        };
      },
      get_menu: async () => assert.fail("Unexpected menu read"),
      view_cart: async () => assert.fail("Unexpected cart read"),
    },
  };
  const { text } = await runGenieTurn(messages, runtime, signal);
  assert.match(text, /Pepper Dosa.*Test Kitchen.*₹150/);
  assert.deepEqual(calls, [{ min_spice: 4 }]);

  const clarification = await runGenieTurn(
    messages,
    {
      ...runtime,
      decide: async () => ({ action: "clarify", topic: "food" }),
    },
    signal,
  );
  assert.match(clarification.text, /\?$/);
  assert.equal(calls.length, 1);

  await assert.rejects(
    runGenieTurn(
      messages,
      {
        ...runtime,
        tools: {
          ...runtime.tools,
          search_restaurants: async () => ({ isError: true, content: [] }),
        },
      },
      signal,
    ),
  );
});

test("Genie requires a budget decision and forwards the cap to MCP", async () => {
  const { createGenieTurn } = await import("../backend/genie/graph");
  const runGenieTurn = createGenieTurn();
  const messages = [
    { role: "user" as const, content: "Find dosa at most ₹343 per serving" },
  ];
  const signal = new AbortController().signal;
  const calls: unknown[] = [];
  const action = {
    action: "search_restaurants",
    change: "new",
    catalogue_query: "dosa",
    sort_by: null,
    heat: null,
    input: null,
  };
  const tools = {
    search_restaurants: async (input: unknown) => {
      calls.push(input);
      return { restaurants: [] };
    },
    get_menu: async () => assert.fail("Unexpected menu read"),
    view_cart: async () => assert.fail("Unexpected cart read"),
  };
  await assert.rejects(
    runGenieTurn(messages, { decide: async () => action, tools }, signal),
  );
  assert.deepEqual(calls, []);
  await runGenieTurn(
    messages,
    { decide: async () => ({ ...action, budget_cap_inr: 343 }), tools },
    signal,
  );
  assert.deepEqual(calls, [{ query: "dosa", max_total: 343 }]);
});

test("an unrestricted diet cannot be used in place of an exact dish type", async () => {
  const { createGenieTurn } = await import("../backend/genie/graph");
  const run = createGenieTurn();
  const messages = [
    { role: "user" as const, content: "Find meat dishes only" },
  ];
  const action = {
    action: "search_restaurants",
    change: "new",
    catalogue_query: null,
    budget_cap_inr: null,
    sort_by: null,
    heat: null,
  };
  const calls: unknown[] = [];
  const tools = {
    search_restaurants: async (input: unknown) => {
      calls.push(input);
      return { restaurants: [] };
    },
    get_menu: async () => assert.fail("Unexpected menu read"),
    view_cart: async () => assert.fail("Unexpected cart read"),
  };
  const signal = new AbortController().signal;
  await assert.rejects(
    run(
      messages,
      { tools, decide: async () => ({ ...action, input: { diet: "nonveg" } }) },
      signal,
    ),
  );
  assert.deepEqual(calls, []);
  await run(
    messages,
    {
      tools,
      decide: async () => ({ ...action, input: { dish_type: "nonveg" } }),
    },
    signal,
  );
  assert.deepEqual(calls, [{ dish_type: "nonveg" }]);
});

test("Genie omits heat and taste that appeared only in assistant history", async () => {
  const { createGenieTurn } = await import("../backend/genie/graph");
  const runGenieTurn = createGenieTurn();
  const messages = [
    { role: "assistant" as const, content: "Would you like something spicy?" },
    { role: "user" as const, content: "Find dosa at most ₹300 per serving" },
  ];
  const calls: unknown[] = [];
  await runGenieTurn(
    messages,
    {
      decide: async () => ({
        action: "search_restaurants",
        change: "new",
        budget_cap_inr: 300,
        catalogue_query: "dosa",
        sort_by: null,
        heat: { user_phrase: "spicy", bounds: { min_spice: 4, max_spice: 5 } },
        input: { preference: "spicy" },
      }),
      tools: {
        search_restaurants: async (input) => {
          calls.push(input);
          return { restaurants: [] };
        },
        get_menu: async () => assert.fail("Unexpected menu read"),
        view_cart: async () => assert.fail("Unexpected cart read"),
      },
    },
    new AbortController().signal,
  );
  assert.deepEqual(calls, [{ query: "dosa", max_total: 300 }]);
});

test("checkpoints retain only compact thread state and resolve a displayed dish with a fresh read", async () => {
  const { MemorySaver } = await import("@langchain/langgraph");
  const { createGenieTurn } = await import("../backend/genie/graph");
  const saver = new MemorySaver();
  const run = createGenieTurn(saver);
  const signal = new AbortController().signal;
  const threadId = "test-thread";
  const dish = {
    id: "D0001",
    name: "Plain Dosa",
    price: 245,
    eta_minutes: 20,
    spice_level: 1,
    veg_type: "veg",
    jain_friendly: false,
    allergens: [],
  };
  const restaurant = {
    id: "R001",
    name: "Dosa Corner",
    city: "Bengaluru",
    cuisine: "Indian",
    rating: 4,
  };
  const tools = {
    search_restaurants: async () => ({
      restaurants: [{ ...restaurant, dishes: [dish] }],
    }),
    get_menu: async (input: unknown) => {
      assert.deepEqual(input, {
        restaurant_id: "R001",
        query: "Plain Dosa",
        max_total: 300,
      });
      return {
        mode: "targeted",
        restaurant: { ...restaurant, is_open: true },
        dishes: [
          { ...dish, price: 250, eligible: true, exclusion_reasons: [] },
        ],
      };
    },
    view_cart: async () => assert.fail("Unexpected cart read"),
  };
  await run(
    [
      {
        role: "user",
        content: "Show dosa, budget ₹300 (temporary transcript marker)",
      },
    ],
    {
      tools,
      decide: async () => ({
        action: "search_restaurants",
        change: "new",
        catalogue_query: "dosa",
        budget_cap_inr: 300,
        sort_by: null,
        heat: null,
        input: null,
      }),
    },
    signal,
    threadId,
  );

  const stored = await saver.getTuple({
    configurable: { thread_id: threadId },
  });
  assert.ok(stored);
  const snapshot = JSON.stringify(stored);
  assert.doesNotMatch(snapshot, /temporary transcript marker|eta_minutes|₹245/);
  assert.match(snapshot, /"dishId":"D0001"/);
  const resumed = await run(
    [{ role: "user", content: "What does the first one cost?" }],
    {
      tools,
      decide: async (_messages, _signal, thread) => {
        assert.equal(thread.search?.max_total, 300);
        assert.equal(thread.displayed[0]?.dishId, "D0001");
        return { action: "dish_reference", position: 1 };
      },
    },
    signal,
    threadId,
  );
  assert.match(resumed.text, /₹250/);
});
