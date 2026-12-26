import assert from "node:assert/strict";
import { test } from "node:test";
import {
  genieChatSchema,
  toGenieMessages,
  resolveGenieMcpUrl,
} from "../backend/genie/chat-input";

test("rejects client identity claims, system messages and unanswered tool history", () => {
  const message = {
    role: "user",
    parts: [{ type: "text", text: "Find dosa" }],
  };
  assert.equal(
    genieChatSchema.safeParse({ messages: [message], userId: "other" }).success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({ messages: [{ ...message, role: "system" }] })
      .success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({ messages: [{ ...message, role: "assistant" }] })
      .success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({
      messages: [{ ...message, parts: [{ type: "tool-search_restaurants" }] }],
    }).success,
    false,
  );
});

test("drops client-provided tool frames and uses only text history", () => {
  const input = genieChatSchema.parse({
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
  const { runGenieTurn } = await import("../backend/genie/graph");
  const signal = new AbortController().signal;
  const messages = [{ role: "user" as const, content: "Find spicy food" }];
  const calls: unknown[] = [];
  const runtime = {
    decide: async () => ({
      action: "search_restaurants",
      budget_cap_inr: null,
      catalogue_query: null,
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
  const { runGenieTurn } = await import("../backend/genie/graph");
  const messages = [
    { role: "user" as const, content: "Find dosa at most ₹343 per serving" },
  ];
  const signal = new AbortController().signal;
  const calls: unknown[] = [];
  const action = {
    action: "search_restaurants",
    catalogue_query: "dosa",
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

test("Genie omits heat and taste that appeared only in assistant history", async () => {
  const { runGenieTurn } = await import("../backend/genie/graph");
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
        budget_cap_inr: 300,
        catalogue_query: "dosa",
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
