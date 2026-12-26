import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";
import { genieInstructions } from "../../prompts/genie-v3";
import { genieToolSchemas } from "./mcp";
import type { toGenieMessages } from "./chat-input";

const { search_restaurants, get_menu, view_cart } = genieToolSchemas;
const questions = {
  food: "What kind of food are you in the mood for?",
  restaurant: "Which restaurant would you like to browse?",
  reference: "Which dish or option do you mean?",
  capability:
    "I can find dishes, show menus or check your cart. What would you like to see?",
};

const budgetCap = search_restaurants.inputSchema.shape.max_total
  .unwrap()
  .nullable()
  .describe(
    "Maximum INR per serving explicitly requested by the user, or null if no cap was requested. Use the stated amount for inclusive caps.",
  );
const catalogueQuery = search_restaurants.inputSchema.shape.query
  .unwrap()
  .nullable()
  .describe(
    "Literal named dish or restaurant, or null when the user gave no name.",
  );
const heatFields = {
  min_spice: true,
  max_spice: true,
  preferred_spice: true,
} as const;
const heat = z
  .strictObject({
    user_phrase: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .describe("Exact words from a user message that request a heat level."),
    bounds: search_restaurants.inputSchema.pick(heatFields),
  })
  .nullable()
  .describe("Use null unless the user explicitly asks for a heat level.");

const decisionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("search_restaurants"),
    budget_cap_inr: budgetCap,
    catalogue_query: catalogueQuery,
    heat,
    input: search_restaurants.inputSchema
      .omit({ max_total: true, query: true, ...heatFields })
      .nullable()
      .describe(
        "Only additional filters the user explicitly requested. Use null when name, budget and heat cover the request.",
      ),
  }),
  z.strictObject({
    action: z.literal("get_menu"),
    budget_cap_inr: budgetCap,
    catalogue_query: catalogueQuery,
    heat,
    input: get_menu.inputSchema.omit({
      max_total: true,
      query: true,
      ...heatFields,
    }),
  }),
  z.strictObject({ action: z.literal("view_cart") }),
  z.strictObject({
    action: z.literal("clarify"),
    topic: z.enum(["food", "restaurant", "reference", "capability"]),
  }),
  z.strictObject({ action: z.literal("acknowledge") }),
]);

type Messages = ReturnType<typeof toGenieMessages>;
type Tools = {
  [Name in keyof typeof genieToolSchemas]: (
    input: z.output<(typeof genieToolSchemas)[Name]["inputSchema"]>,
    signal: AbortSignal,
  ) => Promise<unknown>;
};
type Decision = z.output<typeof decisionSchema>;
type ToolResult = {
  [Name in keyof typeof genieToolSchemas]: {
    name: Name;
    output: z.output<(typeof genieToolSchemas)[Name]["outputSchema"]>;
  };
}[keyof typeof genieToolSchemas];
type Dependencies = {
  decide: (messages: Messages, signal: AbortSignal) => Promise<unknown>;
  tools: Tools;
  onToolCall?: (name: keyof Tools, input: unknown) => void;
};

export async function decideGenieTurn(
  model: LanguageModel,
  messages: Messages,
  signal: AbortSignal,
) {
  const { output } = await generateText({
    model,
    system: genieInstructions,
    messages,
    output: Output.object({
      schema: z.strictObject({ decision: decisionSchema }),
    }),
    providerOptions: { groq: { strictJsonSchema: false } },
    temperature: 0,
    maxOutputTokens: 1000,
    maxRetries: 0,
    abortSignal: signal,
  });
  return output.decision;
}

const state = Annotation.Root({
  messages: Annotation<Messages>(),
  decision: Annotation<Decision>(),
  result: Annotation<ToolResult>(),
  text: Annotation<string>(),
});
const context = Annotation.Root({
  dependencies: Annotation<Dependencies>(),
  signal: Annotation<AbortSignal>(),
});

function phraseInUserText(phrase: string, messages: Messages) {
  const words = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
      .trim();
  const match = words(phrase);
  return (
    Boolean(match) &&
    messages.some(
      ({ role, content }) =>
        role === "user" && ` ${words(content)} `.includes(` ${match} `),
    )
  );
}

function present({ name, output }: ToolResult, decision: Decision) {
  if (name === "view_cart") {
    if (!output.items.length) return "Your cart is empty.";
    const items = output.items.map(
      (item) => `• ${item.quantity} × ${item.name} (₹${item.unit_price} each)`,
    );
    return [
      `Your cart at ${output.restaurant?.name ?? "the restaurant"}`,
      ...items,
      `Total ₹${output.total}`,
    ].join("\n");
  }

  const options =
    name === "get_menu"
      ? output.dishes
          .filter((dish) => dish.eligible)
          .map((dish) => ({ dish, restaurant: output.restaurant }))
      : output.restaurants.flatMap((restaurant) =>
          restaurant.dishes.map((dish) => ({ dish, restaurant })),
        );
  if (!options.length)
    return "I couldn't find any eligible dishes for this request.";

  const filters = "input" in decision ? (decision.input ?? {}) : {};
  const showHeat = "heat" in decision && decision.heat !== null;
  if (filters.sort_by) {
    const field = filters.sort_by === "price" ? "price" : "eta_minutes";
    options.sort((a, b) => a.dish[field] - b.dish[field]);
  }
  const choices = options.slice(0, 3).map(({ dish, restaurant }) => {
    const details = [`₹${dish.price}`, `${dish.eta_minutes} min`];
    if (showHeat) {
      details.push(`heat ${dish.spice_level}/5`);
    }
    if (filters.dish_type) details.push(dish.veg_type);
    return `• ${dish.name} at ${restaurant.name} (${restaurant.id}) · ${details.join(" · ")}`;
  });
  if (filters.exclude_allergens?.length) {
    choices.push(
      "These dishes have none of the excluded allergens listed in the catalogue.",
    );
  }
  if (filters.preference)
    choices.push("The catalogue doesn't verify the requested taste.");
  return choices.join("\n");
}

const graph = new StateGraph(state, context)
  .addNode("interpret", async ({ messages }, runtime) => {
    const { dependencies, signal } = runtime.context!;
    const decision = decisionSchema.parse(
      await dependencies.decide(messages, signal),
    );
    if ("heat" in decision) {
      if (
        decision.heat &&
        !phraseInUserText(decision.heat.user_phrase, messages)
      ) {
        decision.heat = null;
      }
      const preference = decision.input?.preference;
      if (preference && !phraseInUserText(preference, messages)) {
        delete decision.input?.preference;
      }
    }
    return { decision };
  })
  .addNode("respond", ({ decision }) => ({
    text: decision.action === "clarify" ? questions[decision.topic] : "Got it.",
  }))
  .addNode("execute", async ({ decision }, runtime) => {
    const {
      dependencies: { tools, onToolCall },
      signal,
    } = runtime.context!;
    signal.throwIfAborted();
    const priceFilter =
      "budget_cap_inr" in decision && decision.budget_cap_inr !== null
        ? { max_total: decision.budget_cap_inr }
        : {};
    const literalQuery =
      "catalogue_query" in decision && decision.catalogue_query !== null
        ? { query: decision.catalogue_query }
        : {};
    const heatFilters = "heat" in decision ? decision.heat?.bounds : undefined;
    switch (decision.action) {
      case "search_restaurants": {
        const input = search_restaurants.inputSchema.parse({
          ...decision.input,
          ...priceFilter,
          ...literalQuery,
          ...heatFilters,
        });
        onToolCall?.(decision.action, input);
        const output = search_restaurants.outputSchema.parse(
          await tools.search_restaurants(input, signal),
        );
        return { result: { name: decision.action, output } };
      }
      case "get_menu": {
        const input = get_menu.inputSchema.parse({
          ...decision.input,
          ...priceFilter,
          ...literalQuery,
          ...heatFilters,
        });
        onToolCall?.(decision.action, input);
        const output = get_menu.outputSchema.parse(
          await tools.get_menu(input, signal),
        );
        return { result: { name: decision.action, output } };
      }
      case "view_cart": {
        const input = view_cart.inputSchema.parse({});
        onToolCall?.(decision.action, input);
        const output = view_cart.outputSchema.parse(
          await tools.view_cart(input, signal),
        );
        return { result: { name: decision.action, output } };
      }
      default:
        throw new Error("Expected a Genie read decision");
    }
  })
  .addNode("present", ({ result, decision }) => ({
    text: present(result, decision),
  }))
  .addEdge(START, "interpret")
  .addConditionalEdges(
    "interpret",
    ({ decision }) =>
      decision.action === "clarify" || decision.action === "acknowledge"
        ? "respond"
        : "execute",
    ["respond", "execute"],
  )
  .addEdge("respond", END)
  .addEdge("execute", "present")
  .addEdge("present", END)
  .compile();

export async function runGenieTurn(
  messages: Messages,
  dependencies: Dependencies,
  signal: AbortSignal,
) {
  const { text, result } = await graph.invoke(
    { messages },
    { context: { dependencies, signal }, signal },
  );
  return { text, result };
}
