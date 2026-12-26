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
import { genieInstructions } from "../../prompts/genie-v5";
import { genieToolSchemas } from "./mcp";
import { parseGroqQuota, type GroqQuota } from "./quota";
import type { toGenieMessages } from "./chat-input";
import {
  applyMemoryHints,
  tastePreferenceSchema,
  type MemoryRecallResult,
  type MemorySaveResult,
  type MemoryTrace,
  type TastePreference,
} from "./memory";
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
    "I can find dishes, filter by budget, spice, diet, or delivery time, browse restaurant menus, check your cart, and remember soft taste preferences. What are you in the mood for?",
};
const greetingReply =
  "Hi! I'm Genie. Tell me a dish, craving, spice level, or budget and I'll find matching options for you.";
const saveRejections = {
  profile_restriction:
    "Allergies and dietary rules belong in your ordering profile, not taste memory.",
  temporary:
    "Temporary budgets and one-off requests stay in this chat and aren't saved to taste memory.",
  personal_data:
    "I don't save personal details, addresses, or account information to taste memory.",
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

const saveRejectReason = z.enum([
  "profile_restriction",
  "temporary",
  "personal_data",
]);

const decisionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("search_restaurants"),
    change: z.enum(["new", "refine"]),
    remove: z.array(searchField).optional(),
    use_memory: z
      .boolean()
      .optional()
      .describe(
        "True only for a new open-ended or personalized discovery request. False for refinements or named lookups.",
      ),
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
    action: z.literal("save_preference"),
    preferred_spice: z.int().min(0).max(5).nullable(),
    preference: z.string().trim().min(1).max(120).nullable(),
    reject_reason: saveRejectReason.nullable(),
  }),
  z.strictObject({
    action: z.literal("clarify"),
    topic: z.enum(topics),
  }),
  z.strictObject({ action: z.literal("greet") }),
  z.strictObject({ action: z.literal("acknowledge") }),
]);

type Messages = ReturnType<typeof toGenieMessages>;
type Tools = {
  [Name in keyof typeof genieToolSchemas]: (
    input: z.output<(typeof genieToolSchemas)[Name]["inputSchema"]>,
    signal: AbortSignal,
  ) => Promise<unknown>;
};
type MemoryPort = {
  saveTaste: (
    taste: TastePreference,
    signal: AbortSignal,
  ) => Promise<MemorySaveResult>;
  recallTastes: (
    query: string,
    signal: AbortSignal,
  ) => Promise<MemoryRecallResult>;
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
  memory?: MemoryPort;
  onToolCall?: (name: keyof Tools, input: unknown) => void;
};

export async function decideGenieTurn(
  model: LanguageModel,
  messages: Messages,
  signal: AbortSignal,
  thread: ThreadState,
  onQuota?: (quota: GroqQuota) => void,
) {
  const { output, response } = await generateText({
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
  const quota = parseGroqQuota(response.headers);
  if (quota) onQuota?.(quota);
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
      recallMemory?: boolean;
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
  memoryToSave: () => new UntrackedValueChannel<TastePreference | null>(),
  memoryTrace: () => new UntrackedValueChannel<MemoryTrace | null>(),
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

function latestUserText(messages: Messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") return messages[i]!.content;
  }
  return "";
}

function formatSavedTaste(taste: TastePreference) {
  const parts: string[] = [];
  if (taste.preferred_spice !== undefined) {
    parts.push(`spice level around ${taste.preferred_spice}/5`);
  }
  if (taste.preference) {
    parts.push(`"${taste.preference}"`);
  }
  return parts.join(" and ");
}

function diversifyOptions<T extends { restaurant: { id: string } }>(
  options: T[],
  limit: number,
): T[] {
  const picked: T[] = [];
  const seenRestaurants = new Set<string>();
  const overflow: T[] = [];
  for (const option of options) {
    if (!seenRestaurants.has(option.restaurant.id)) {
      seenRestaurants.add(option.restaurant.id);
      picked.push(option);
      if (picked.length === limit) return picked;
    } else {
      overflow.push(option);
    }
  }
  return [...picked, ...overflow].slice(0, limit);
}

function describeSearchFilters(
  filters: Partial<z.output<typeof search_restaurants.inputSchema>>,
) {
  const tags: string[] = [];
  if (filters.sort_by === "eta") tags.push("fastest");
  if (filters.sort_by === "price") tags.push("lowest-priced");
  if (filters.min_spice !== undefined && filters.min_spice >= 4) {
    tags.push("spicy");
  } else if (filters.max_spice !== undefined && filters.max_spice <= 2) {
    tags.push("mild");
  }
  if (filters.dish_type) {
    tags.push(filters.dish_type === "nonveg" ? "non-veg" : filters.dish_type);
  }
  if (filters.cuisine) tags.push(filters.cuisine);
  const label = tags.join(" ");
  const suffix: string[] = [];
  if (filters.query) suffix.push(`matching "${filters.query}"`);
  if (filters.max_total !== undefined) {
    suffix.push(`under ₹${filters.max_total}`);
  }
  if (filters.max_eta_minutes !== undefined) {
    suffix.push(`within ${filters.max_eta_minutes} min`);
  }
  return { label, suffix: suffix.join(" ") };
}

function present(
  { name, output }: ToolResult,
  plan: Plan,
  memoryTrace?: MemoryTrace | null,
) {
  if (name === "view_cart") {
    if (!output.items.length)
      return {
        text: "Your cart is empty. Want to look for something to order?",
        displayed: [],
      };
    const items = output.items.map(
      (item) => `• ${item.quantity} × ${item.name} (₹${item.unit_price} each)`,
    );
    return {
      text: [
        `Your cart at ${output.restaurant?.name ?? "the restaurant"}:`,
        ...items,
        `Total: ₹${output.total}`,
      ].join("\n"),
      displayed: [],
    };
  }

  const options: Array<{
    dish: {
      id: string;
      name: string;
      price: number;
      eta_minutes: number;
      spice_level: number;
      veg_type: "veg" | "egg" | "nonveg";
    };
    restaurant: { id: string; name: string };
  }> =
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
      text: "I couldn't find any eligible dishes matching those filters right now. Want to loosen one filter or try a different dish?",
      displayed: [],
    };

  const filters = plan.name === "view_cart" ? {} : plan.input;
  const appliedMemory = memoryTrace?.applied ?? [];
  const showHeat =
    filters.min_spice !== undefined ||
    filters.max_spice !== undefined ||
    filters.preferred_spice !== undefined;
  if (filters.sort_by) {
    const field = filters.sort_by === "price" ? "price" : "eta_minutes";
    options.sort((a, b) => a.dish[field] - b.dish[field]);
  }
  const shown =
    name === "search_restaurants"
      ? diversifyOptions(options, 3)
      : options.slice(0, 3);

  const countWord = shown.length === 1 ? "option" : "options";
  let leadIn: string;
  if (name === "get_menu") {
    leadIn =
      shown.length === 1
        ? `Here is the matching option from ${output.restaurant.name}:`
        : `Here are ${shown.length} options from ${output.restaurant.name}:`;
  } else {
    const { label, suffix } = describeSearchFilters(filters);
    const noun = label ? `${label} ${countWord}` : countWord;
    leadIn = suffix
      ? `Here ${shown.length === 1 ? "is" : "are"} ${shown.length} ${noun} ${suffix}:`
      : `Here ${shown.length === 1 ? "is" : "are"} ${shown.length} ${noun} for you:`;
  }

  const choices = shown.map(({ dish, restaurant }) => {
    const details = [`₹${dish.price}`, `${dish.eta_minutes} min`];
    if (showHeat) {
      details.push(`heat ${dish.spice_level}/5`);
    }
    if (filters.dish_type) details.push(dish.veg_type);
    return name === "get_menu"
      ? `• ${dish.name} · ${details.join(" · ")}`
      : `• ${dish.name} — ${restaurant.name} · ${details.join(" · ")}`;
  });

  const lines = [leadIn, ...choices];
  if (filters.exclude_allergens?.length) {
    lines.push(
      "Allergen note: none of these have your excluded allergens listed in the catalogue (not a medical guarantee).",
    );
  }
  if (appliedMemory.length > 0) {
    lines.push("Applied your saved taste preference as a soft suggestion.");
  }
  if (filters.preference) {
    lines.push(
      "Heads up: the catalogue doesn't list nutrition or verified taste tags, so these are the closest semantic matches available.",
    );
  }
  if (name === "search_restaurants") {
    lines.push(
      "Want to check one of these menus, or narrow by budget, spice, or delivery time?",
    );
  } else if (shown.length > 1) {
    lines.push("Want to filter this menu by price, spice, or dish type?");
  }

  return {
    text: lines.join("\n"),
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
        if (
          decision.action === "save_preference" &&
          decision.preference &&
          !phraseInUserText(decision.preference, messages)
        ) {
          decision.preference = null;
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
        decision.action === "greet" ||
        decision.action === "clarify"
      ) {
        return { plan: null, memoryToSave: null };
      }
      if (decision.action === "save_preference") {
        if (decision.reject_reason) {
          return {
            plan: null,
            memoryToSave: null,
            memoryTrace: {
              op: "save",
              status: "rejected",
              count: 0,
              applied: [],
              durationMs: 0,
            },
          };
        }
        const parsed = tastePreferenceSchema.safeParse({
          ...(decision.preferred_spice === null
            ? {}
            : { preferred_spice: decision.preferred_spice }),
          ...(decision.preference === null
            ? {}
            : { preference: decision.preference }),
        });
        if (!parsed.success) {
          return {
            decision: { action: "clarify", topic: "food" } as const,
            plan: null,
            memoryToSave: null,
          };
        }
        return { plan: null, memoryToSave: parsed.data };
      }
      try {
        let plan: Plan;
        switch (decision.action) {
          case "search_restaurants": {
            const input = applySearchChange(
              thread.search,
              decision.change,
              decision.remove ?? [],
              requestedFilters(decision),
            );
            // Skip memory on refinements and exact named searches.
            const recallMemory =
              Boolean(decision.use_memory) &&
              decision.change === "new" &&
              input.query === undefined;
            plan = {
              name: decision.action,
              input,
              recallMemory,
            };
            break;
          }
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
                memoryToSave: null,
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
        return { plan, memoryToSave: null };
      } catch {
        return { plan: null, memoryToSave: null, failed: true };
      }
    })
    .addNode("save_memory", async ({ memoryToSave }, runtime) => {
      const {
        dependencies: { memory },
        signal,
      } = runtime.context!;
      if (!memoryToSave) {
        return {
          text: "I couldn't save that taste preference right now. Please try again later.",
        };
      }
      if (!memory) {
        return {
          memoryTrace: {
            op: "save",
            status: "unavailable",
            count: 0,
            applied: [],
            durationMs: 0,
          },
          text: "Taste memory is unavailable right now, so I didn't save that preference.",
        };
      }
      const saved = await memory.saveTaste(memoryToSave, signal);
      if (!saved.ok) {
        return {
          memoryTrace: saved.trace,
          text: "I couldn't save that taste preference right now. Please try again later.",
        };
      }
      return {
        memoryTrace: saved.trace,
        text: `Saved your taste preference (${formatSavedTaste(memoryToSave)}) as a soft suggestion for future chats.`,
      };
    })
    .addNode("respond", ({ decision, thread = emptyThread }) => {
      if (decision?.action === "save_preference" && decision.reject_reason) {
        return { text: saveRejections[decision.reject_reason] };
      }
      if (decision?.action === "greet") {
        return { text: greetingReply };
      }
      return decision?.action === "clarify"
        ? {
            thread: { ...thread, pending: decision.topic },
            text: questions[decision.topic],
          }
        : { text: "Got it." };
    })
    .addNode("execute", async ({ plan }, runtime) => {
      const {
        messages,
        dependencies: { tools, memory, onToolCall },
        signal,
      } = runtime.context!;
      if (!plan) return { failed: true };
      try {
        signal.throwIfAborted();
        let activePlan = plan;
        let memoryTrace: MemoryTrace | null = null;
        if (plan.name === "search_restaurants" && plan.recallMemory && memory) {
          const recalled = await memory.recallTastes(
            latestUserText(messages),
            signal,
          );
          if (recalled.ok && recalled.hints.length > 0) {
            const merged = applyMemoryHints(plan.input, recalled.hints);
            activePlan = {
              ...plan,
              input: search_restaurants.inputSchema.parse(merged.filters),
            };
            memoryTrace = { ...recalled.trace, applied: merged.applied };
          } else {
            memoryTrace = recalled.trace;
          }
          signal.throwIfAborted();
        }
        onToolCall?.(activePlan.name, activePlan.input);
        switch (activePlan.name) {
          case "search_restaurants":
            return {
              plan: activePlan,
              memoryTrace,
              result: {
                name: activePlan.name,
                output: search_restaurants.outputSchema.parse(
                  await tools.search_restaurants(activePlan.input, signal),
                ),
              },
            };
          case "get_menu":
            return {
              plan: activePlan,
              memoryTrace,
              result: {
                name: activePlan.name,
                output: get_menu.outputSchema.parse(
                  await tools.get_menu(activePlan.input, signal),
                ),
              },
            };
          case "view_cart":
            return {
              plan: activePlan,
              memoryTrace,
              result: {
                name: activePlan.name,
                output: view_cart.outputSchema.parse(
                  await tools.view_cart(activePlan.input, signal),
                ),
              },
            };
        }
      } catch {
        return { failed: true };
      }
    })
    .addNode(
      "present",
      ({ result, plan, memoryTrace, thread = emptyThread }, runtime) => {
        if (!plan || !result || runtime.context!.signal.aborted)
          return { failed: true };
        const { text, displayed } = present(result, plan, memoryTrace);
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
      },
    )
    .addEdge(START, "interpret")
    .addEdge("interpret", "apply")
    .addConditionalEdges(
      "apply",
      ({ failed, plan, memoryToSave }) =>
        failed
          ? END
          : memoryToSave
            ? "save_memory"
            : plan
              ? "execute"
              : "respond",
      [END, "save_memory", "execute", "respond"],
    )
    .addEdge("save_memory", END)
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
    const { text, result, memoryTrace, failed } = await graph.invoke(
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
    return { text, result, memoryTrace: memoryTrace ?? null };
  };
}
