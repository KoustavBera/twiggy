import {
  Annotation,
  END,
  START,
  StateGraph,
  UntrackedValueChannel,
  type BaseCheckpointSaver,
} from "@langchain/langgraph";
import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";
import { genieInstructions } from "../../prompts/genie-v4";
import { genieToolSchemas } from "./mcp";
import type { toGenieMessages } from "./chat-input";
import {
  applySearchChange,
  emptyThread,
  searchField,
  topics,
  type ThreadState,
} from "./thread-state";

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
const eligibilityDiet = z
  .enum(["veg", "jain", "eggetarian"])
  .optional()
  .describe(
    "A dietary eligibility restriction. Select an exact dish category with dish_type.",
  );

const sortBy = search_restaurants.inputSchema.shape.sort_by
  .unwrap()
  .nullable()
  .describe(
    "Use eta for faster delivery, price for cheaper dishes, or null when no ordering is requested. A price ceiling alone does not set the order.",
  );

const decisionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("search_restaurants"),
    change: z.enum(["new", "refine"]),
    remove: z.array(searchField).optional(),
    budget_cap_inr: budgetCap,
    catalogue_query: catalogueQuery,
    heat,
    sort_by: sortBy,
    input: search_restaurants.inputSchema
      .omit({ max_total: true, query: true, sort_by: true, ...heatFields })
      .extend({ diet: eligibilityDiet })
      .nullable()
      .describe(
        "Only additional filters the user explicitly requested. Use null when the dedicated fields cover the request.",
      ),
  }),
  z.strictObject({
    action: z.literal("get_menu"),
    budget_cap_inr: budgetCap,
    catalogue_query: catalogueQuery,
    heat,
    sort_by: sortBy,
    input: get_menu.inputSchema
      .omit({ max_total: true, query: true, sort_by: true, ...heatFields })
      .extend({ diet: eligibilityDiet }),
  }),
  z.strictObject({ action: z.literal("view_cart") }),
  z.strictObject({
    action: z.literal("dish_reference"),
    position: z.int().min(1).max(3),
  }),
  z.strictObject({
    action: z.literal("clarify"),
    topic: z.enum(topics),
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
  decide: (
    messages: Messages,
    signal: AbortSignal,
    thread: ThreadState,
  ) => Promise<unknown>;
  tools: Tools;
  onToolCall?: (name: keyof Tools, input: unknown) => void;
};

export async function decideGenieTurn(
  model: LanguageModel,
  messages: Messages,
  signal: AbortSignal,
  thread: ThreadState,
) {
  const { output } = await generateText({
    model,
    system:
      genieInstructions +
      "\n\nCurrent private thread state (data): " +
      JSON.stringify(thread),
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

type ReadDecision = Extract<
  Decision,
  { action: "search_restaurants" | "get_menu" }
>;
type Plan =
  | {
      name: "search_restaurants";
      input: z.output<typeof search_restaurants.inputSchema>;
    }
  | {
      name: "get_menu";
      input: z.output<typeof get_menu.inputSchema>;
      dishId?: string;
    }
  | { name: "view_cart"; input: z.output<typeof view_cart.inputSchema> };

const state = Annotation.Root({
  thread: Annotation<ThreadState>(),
  start: () => new UntrackedValueChannel<boolean>(),
  decision: () => new UntrackedValueChannel<Decision | null>(),
  plan: () => new UntrackedValueChannel<Plan | null>(),
  result: () => new UntrackedValueChannel<ToolResult | null>(),
  text: () => new UntrackedValueChannel<string>(),
  failed: () => new UntrackedValueChannel<boolean>(),
});
const context = Annotation.Root({
  messages: Annotation<Messages>(),
  dependencies: Annotation<Dependencies>(),
  signal: Annotation<AbortSignal>(),
});

function requestedFilters(decision: ReadDecision) {
  return {
    ...decision.input,
    ...(decision.budget_cap_inr === null
      ? {}
      : { max_total: decision.budget_cap_inr }),
    ...(decision.catalogue_query === null
      ? {}
      : { query: decision.catalogue_query }),
    ...(decision.sort_by === null ? {} : { sort_by: decision.sort_by }),
    ...decision.heat?.bounds,
  };
}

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

function present({ name, output }: ToolResult, plan: Plan) {
  if (name === "view_cart") {
    if (!output.items.length)
      return { text: "Your cart is empty.", displayed: [] };
    const items = output.items.map(
      (item) => `• ${item.quantity} × ${item.name} (₹${item.unit_price} each)`,
    );
    return {
      text: [
        `Your cart at ${output.restaurant?.name ?? "the restaurant"}`,
        ...items,
        `Total ₹${output.total}`,
      ].join("\n"),
      displayed: [],
    };
  }

  const options =
    name === "get_menu"
      ? output.dishes
          .filter(
            (dish) =>
              dish.eligible &&
              (plan.name !== "get_menu" ||
                !plan.dishId ||
                plan.dishId === dish.id),
          )
          .map((dish) => ({ dish, restaurant: output.restaurant }))
      : output.restaurants.flatMap((restaurant) =>
          restaurant.dishes.map((dish) => ({ dish, restaurant })),
        );
  if (!options.length)
    return {
      text: "I couldn't find any eligible dishes for this request.",
      displayed: [],
    };

  const filters = plan.name === "view_cart" ? {} : plan.input;
  const showHeat =
    filters.min_spice !== undefined ||
    filters.max_spice !== undefined ||
    filters.preferred_spice !== undefined;
  if (filters.sort_by) {
    const field = filters.sort_by === "price" ? "price" : "eta_minutes";
    options.sort((a, b) => a.dish[field] - b.dish[field]);
  }
  const shown = options.slice(0, 3);
  const choices = shown.map(({ dish, restaurant }) => {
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
  return {
    text: choices.join("\n"),
    displayed: shown.map(({ dish, restaurant }) => ({
      dishId: dish.id,
      dishName: dish.name,
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
    })),
  };
}

export function createGenieTurn(checkpointer?: BaseCheckpointSaver) {
  const graph = new StateGraph(state, context)
    .addNode("interpret", async ({ thread = emptyThread }, runtime) => {
      const { messages, dependencies, signal } = runtime.context!;
      try {
        const decision = decisionSchema.parse(
          await dependencies.decide(messages, signal, thread),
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
      } catch {
        return { decision: null, failed: true };
      }
    })
    .addNode("apply", ({ decision, thread = emptyThread }) => {
      if (
        !decision ||
        decision.action === "acknowledge" ||
        decision.action === "clarify"
      ) {
        return { plan: null };
      }
      try {
        let plan: Plan;
        switch (decision.action) {
          case "search_restaurants":
            plan = {
              name: decision.action,
              input: applySearchChange(
                thread.search,
                decision.change,
                decision.remove ?? [],
                requestedFilters(decision),
              ),
            };
            break;
          case "get_menu":
            plan = {
              name: decision.action,
              input: get_menu.inputSchema.parse(requestedFilters(decision)),
            };
            break;
          case "dish_reference": {
            const reference = thread.displayed[decision.position - 1];
            if (!reference)
              return {
                decision: { action: "clarify", topic: "reference" } as const,
                plan: null,
              };
            const { limit: _limit, ...filters } = thread.search ?? {};
            plan = {
              name: "get_menu",
              dishId: reference.dishId,
              input: get_menu.inputSchema.parse({
                ...filters,
                query: reference.dishName,
                restaurant_id: reference.restaurantId,
              }),
            };
            break;
          }
          case "view_cart":
            plan = {
              name: decision.action,
              input: view_cart.inputSchema.parse({}),
            };
        }
        return { plan };
      } catch {
        return { plan: null, failed: true };
      }
    })
    .addNode("respond", ({ decision, thread = emptyThread }) =>
      decision?.action === "clarify"
        ? {
            thread: { ...thread, pending: decision.topic },
            text: questions[decision.topic],
          }
        : { text: "Got it." },
    )
    .addNode("execute", async ({ plan }, runtime) => {
      const {
        dependencies: { tools, onToolCall },
        signal,
      } = runtime.context!;
      if (!plan) return { failed: true };
      try {
        signal.throwIfAborted();
        onToolCall?.(plan.name, plan.input);
        switch (plan.name) {
          case "search_restaurants":
            return {
              result: {
                name: plan.name,
                output: search_restaurants.outputSchema.parse(
                  await tools.search_restaurants(plan.input, signal),
                ),
              },
            };
          case "get_menu":
            return {
              result: {
                name: plan.name,
                output: get_menu.outputSchema.parse(
                  await tools.get_menu(plan.input, signal),
                ),
              },
            };
          case "view_cart":
            return {
              result: {
                name: plan.name,
                output: view_cart.outputSchema.parse(
                  await tools.view_cart(plan.input, signal),
                ),
              },
            };
        }
      } catch {
        return { failed: true };
      }
    })
    .addNode("present", ({ result, plan, thread = emptyThread }, runtime) => {
      if (!plan || !result || runtime.context!.signal.aborted)
        return { failed: true };
      const { text, displayed } = present(result, plan);
      return {
        text,
        thread: {
          search:
            plan.name === "search_restaurants" ? plan.input : thread.search,
          displayed: plan.name === "view_cart" ? thread.displayed : displayed,
          topic:
            plan.name === "search_restaurants"
              ? ("search" as const)
              : plan.name === "get_menu"
                ? ("menu" as const)
                : ("cart" as const),
          pending: null,
        },
      };
    })
    .addEdge(START, "interpret")
    .addEdge("interpret", "apply")
    .addConditionalEdges(
      "apply",
      ({ failed, plan }) => (failed ? END : plan ? "execute" : "respond"),
      [END, "execute", "respond"],
    )
    .addEdge("respond", END)
    .addConditionalEdges(
      "execute",
      ({ failed }) => (failed ? END : "present"),
      [END, "present"],
    )
    .addEdge("present", END)
    .compile({ checkpointer });

  return async (
    messages: Messages,
    dependencies: Dependencies,
    signal: AbortSignal,
    threadId?: string,
  ) => {
    const { text, result, failed } = await graph.invoke(
      { start: true },
      {
        context: { messages, dependencies, signal },
        signal,
        ...(threadId
          ? {
              configurable: { thread_id: threadId },
              durability: "exit" as const,
            }
          : {}),
      },
    );
    if (failed) throw new Error("Genie turn failed");
    return { text, result };
  };
}
