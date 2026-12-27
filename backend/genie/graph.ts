import { describeDish, noMatch } from "./recommendations";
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
import {
  type AddToCartArguments,
  type UpdateCartArguments,
} from "../contracts/cart";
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
  appendRecentTurn,
  applySearchChange,
  emptyThread,
  searchField,
  summarizeThreadForModel,
  topics,
  type PendingApproval,
  type ThreadState,
} from "./thread-state";

const {
  search_restaurants,
  get_menu,
  view_cart,
  add_to_cart,
  preview_order,
  place_order,
  track_order,
  cancel_order,
  get_order_history,
} = genieToolSchemas;

const questions = {
  food: "What kind of food are you in the mood for?",
  restaurant: "Which restaurant would you like to browse?",
  reference: "Which dish or option do you mean?",
  order: "Which order would you like me to check?",
  capability:
    "I can find dishes, filter by budget, spice, diet, or delivery time, browse menus, add or edit items in your cart, preview and place orders with your approval, and track or cancel orders. What are you in the mood for?",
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

export type GenieUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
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

const dishIdSchema = z.string().regex(/^D\d{4}$/);
const orderIdSchema = z.uuid();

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
      .omit({
        reference_dish_id: true,
        milder: true,
        max_total: true,
        query: true,
        sort_by: true,
        ...heatFields,
      })
      .extend({ diet: eligibilityDiet }),
  }),
  z.strictObject({
    action: z.literal("find_substitute"),
    dish_id: dishIdSchema.nullable(),
    milder: z.boolean(),
    input: search_restaurants.inputSchema
      .omit({ limit: true })
      .extend({ diet: eligibilityDiet }),
  }),
  z.strictObject({ action: z.literal("view_cart") }),
  z.strictObject({
    action: z.literal("add_to_cart"),
    dish_id: dishIdSchema.nullable(),
    position: z.int().min(1).max(3).nullable(),
    quantity: z.int().positive().max(50).nullable(),
  }),
  z.strictObject({
    action: z.literal("update_cart"),
    operation: z.enum(["set_quantity", "remove", "swap", "clear"]),
    dish_id: dishIdSchema.nullable(),
    position: z.int().min(1).max(3).nullable(),
    replacement_dish_id: dishIdSchema.nullable(),
    replacement_position: z.int().min(1).max(3).nullable(),
    quantity: z.int().positive().max(50).nullable(),
  }),
  z.strictObject({ action: z.literal("preview_order") }),
  z.strictObject({ action: z.literal("confirm_pending") }),
  z.strictObject({ action: z.literal("decline_pending") }),
  z.strictObject({
    action: z.literal("track_order"),
    order_id: orderIdSchema.nullable(),
  }),
  z.strictObject({
    action: z.literal("cancel_order"),
    order_id: orderIdSchema.nullable(),
  }),
  z.strictObject({
    action: z.literal("get_order_history"),
    limit: z.int().min(1).max(50).nullable(),
  }),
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
type ToolName = keyof typeof genieToolSchemas;
type ToolResult = {
  [Name in ToolName]: {
    name: Name;
    output: z.output<(typeof genieToolSchemas)[Name]["outputSchema"]>;
  };
}[ToolName];
type Dependencies = {
  decide: (
    messages: Messages,
    signal: AbortSignal,
    thread: ThreadState,
  ) => Promise<unknown>;
  tools: Tools;
  memory?: MemoryPort;
  onToolCall?: (name: ToolName, input: unknown, toolCallId?: string) => void;
  onToolResult?: (
    name: ToolName,
    output: unknown,
    toolCallId?: string,
    isError?: boolean,
  ) => void;
};

export async function decideGenieTurn(
  model: LanguageModel,
  messages: Messages,
  signal: AbortSignal,
  thread: ThreadState,
  onQuota?: (quota: GroqQuota) => void,
  onUsage?: (usage: GenieUsage) => void,
) {
  const { output, response, usage } = await generateText({
    model,
    system:
      genieInstructions +
      "\n\nCurrent private thread state (data): " +
      JSON.stringify(summarizeThreadForModel(thread)),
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
  if (usage) {
    const inputTokens =
      typeof usage.inputTokens === "number" ? usage.inputTokens : null;
    const outputTokens =
      typeof usage.outputTokens === "number" ? usage.outputTokens : null;
    const totalTokens =
      typeof usage.totalTokens === "number"
        ? usage.totalTokens
        : inputTokens !== null && outputTokens !== null
          ? inputTokens + outputTokens
          : null;
    onUsage?.({ inputTokens, outputTokens, totalTokens });
  }
  return output.decision;
}

type ReadDecision = Extract<
  Decision,
  { action: "search_restaurants" | "get_menu" }
>;
type Plan =
  | {
      name: "find_substitute";
      request: Extract<Decision, { action: "find_substitute" }>;
    }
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
  | { name: "view_cart"; input: z.output<typeof view_cart.inputSchema> }
  | {
      name: "add_to_cart";
      input: AddToCartArguments;
    }
  | {
      name: "update_cart";
      input: UpdateCartArguments;
    }
  | {
      name: "update_cart_dynamic";
      operation: "set_quantity" | "remove" | "swap";
      dishId: string | null;
      position: number | null;
      replacementDishId: string | null;
      quantity: number | null;
    }
  | {
      name: "preview_order";
      input: z.output<typeof preview_order.inputSchema>;
    }
  | {
      name: "confirm_pending";
      approval: PendingApproval;
    }
  | {
      name: "track_order";
      orderId: string | null;
    }
  | {
      name: "request_cancel_order";
      orderId: string | null;
    }
  | {
      name: "get_order_history";
      input: z.output<typeof get_order_history.inputSchema>;
    };

const state = Annotation.Root({
  thread: Annotation<ThreadState>(),
  start: () => new UntrackedValueChannel<boolean>(),
  decision: () => new UntrackedValueChannel<Decision | null>(),
  plan: () => new UntrackedValueChannel<Plan | null>(),
  memoryToSave: () => new UntrackedValueChannel<TastePreference | null>(),
  memoryTrace: () => new UntrackedValueChannel<MemoryTrace | null>(),
  result: () => new UntrackedValueChannel<ToolResult | null>(),
  directReply: () => new UntrackedValueChannel<{
    text: string;
    thread?: ThreadState;
  } | null>(),
  text: () => new UntrackedValueChannel<string>(),
  failed: () => new UntrackedValueChannel<boolean>(),
  toolLatencyMs: () => new UntrackedValueChannel<number>(),
  toolCallCount: () => new UntrackedValueChannel<number>(),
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
    suffix.push(`up to ₹${filters.max_total}`);
  }
  if (filters.max_eta_minutes !== undefined) {
    suffix.push(`within ${filters.max_eta_minutes} min`);
  }
  return { label, suffix: suffix.join(" ") };
}

function readMcpError(
  raw: unknown,
): { code: string; message: string } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
    _meta?: Record<string, unknown>;
  };
  if (record.isError !== true) return null;
  const meta = record._meta?.["twiggy/cart_error"] as
    | { code?: unknown; message?: unknown }
    | undefined;
  const text =
    typeof meta?.message === "string"
      ? meta.message
      : typeof record.content?.[0]?.text === "string"
        ? record.content[0].text
        : "That action could not be completed.";
  const safeMessage = text.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    "[redacted]",
  );
  const code = typeof meta?.code === "string" ? meta.code : "tool_error";
  return { code, message: safeMessage };
}

function formatCartLines(
  cart: z.output<typeof view_cart.outputSchema>,
  prefix: string,
) {
  if (!cart.items.length) {
    return "Your cart is empty. Want to look for something to order?";
  }
  const items = cart.items.map(
    (item) => `• ${item.quantity} × ${item.name} (₹${item.unit_price} each)`,
  );
  const lines = [
    `${prefix} ${cart.restaurant?.name ?? "the restaurant"}:`,
    ...items,
    cart.eta_minutes !== null
      ? `Total: ₹${cart.total} · ETA ${cart.eta_minutes} min`
      : `Total: ₹${cart.total}`,
  ];
  for (const warning of cart.warnings) {
    lines.push(warning.message);
  }
  return lines.join("\n");
}

function formatTrackingReply(
  order: z.output<typeof track_order.outputSchema>,
) {
  const status = order.status.toLowerCase().replaceAll("_", " ");
  const minutes = Math.ceil(order.remaining_seconds / 60);
  if (order.status === "CANCELLED") {
    return "Your order has been cancelled.";
  }
  if (order.status === "DELIVERED") {
    return "Your order has been delivered.";
  }
  const cancelNote = order.can_cancel
    ? "Cancellation is still open — say \"cancel my order\" if you'd like to cancel."
    : "Cancellation is closed because preparation has started.";
  return `Order status: ${status} (${order.progress_percent}% complete, about ${minutes} min remaining). ${cancelNote}`;
}

function present(
  { name, output }: ToolResult,
  plan: Plan,
  memoryTrace?: MemoryTrace | null,
) {
  if (name === "view_cart") {
    const out = output as z.output<typeof view_cart.outputSchema>;
    if (!out.items.length)
      return {
        text: "Your cart is empty. Want to look for something to order?",
        displayed: [],
      };
    return {
      text: formatCartLines(out, "Your cart at"),
      displayed: [],
    };
  }
  if (name === "add_to_cart" || name === "update_cart") {
    const out = output as z.output<typeof view_cart.outputSchema>;
    if (!out.items.length) {
      return {
        text: "Your cart is now empty.",
        displayed: [],
      };
    }
    return {
      text: `${formatCartLines(out, "Updated your cart at")}\nSay "place my order" when you're ready to review and confirm.`,
      displayed: [],
    };
  }
  if (name === "get_order_history") {
    const out = output as z.output<typeof get_order_history.outputSchema>;
    if (!out.orders.length) {
      return {
        text: "You haven't placed any orders yet.",
        displayed: [],
      };
    }
    const lines = out.orders.map((order) => {
      const status = order.status.toLowerCase().replaceAll("_", " ");
      const date = new Date(order.placed_at).toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
      });
      return `• ${order.restaurant.name} · ₹${order.total} · ${status} (${date})`;
    });
    return {
      text: [`Here are your recent orders:`, ...lines].join("\n"),
      displayed: [],
    };
  }
  if (name === "track_order") {
    const out = output as z.output<typeof track_order.outputSchema>;
    return {
      text: formatTrackingReply(out),
      displayed: [],
    };
  }
  if (name === "cancel_order") {
    const out = output as z.output<typeof cancel_order.outputSchema>;
    return {
      text: formatTrackingReply(out),
      displayed: [],
    };
  }
  if (name === "preview_order") {
    const out = output as z.output<typeof preview_order.outputSchema>;
    const items = out.items.map(
      (item) => `• ${item.quantity} × ${item.name} (₹${item.unit_price} each)`,
    );
    const approvalPrompt = out.double_confirmation_required
      ? "Because this total is above ₹2,000, I'll need two separate approvals. Reply \"yes\" for the first approval, or \"no\" to cancel."
      : "Reply \"yes\" to place this order, or \"no\" to keep your cart unchanged.";
    return {
      text: [
        `Order preview for ${out.restaurant.name}:`,
        ...items,
        `Deliver to: ${out.delivery_address_summary}`,
        `Total: ₹${out.total} · ETA ${out.eta_minutes} min`,
        approvalPrompt,
      ].join("\n"),
      displayed: [],
    };
  }
  if (name === "place_order") {
    const out = output as z.output<typeof place_order.outputSchema>;
    if (out.status === "additional_confirmation_required") {
      return {
        text: `Second approval required for your ₹${out.total} order. Reply "yes" again to confirm and place it, or "no" to cancel.`,
        displayed: [],
      };
    }
    return {
      text: `Order placed! Total ₹${out.total}, estimated delivery in ${out.eta_minutes} min. You can say "track my order" anytime.`,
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
      allergens: z.output<
        typeof get_menu.outputSchema
      >["dishes"][number]["allergens"];
    };
    restaurant: { id: string; name: string };
  }> =
    name === "get_menu"
      ? (output as z.output<typeof get_menu.outputSchema>).dishes
          .filter(
            (dish) =>
              dish.eligible &&
              (plan.name !== "get_menu" ||
                !plan.dishId ||
                plan.dishId === dish.id),
          )
          .map((dish) => ({
            dish,
            restaurant: (output as z.output<typeof get_menu.outputSchema>)
              .restaurant,
          }))
      : (
          output as z.output<typeof search_restaurants.outputSchema>
        ).restaurants.flatMap((restaurant) =>
          restaurant.dishes.map((dish) => ({ dish, restaurant })),
        );
  if (!options.length)
    return {
      text: noMatch(
        "required_changes" in output ? output.required_changes : undefined,
      ),
      displayed: [],
    };

  const filters =
    plan.name === "search_restaurants" || plan.name === "get_menu"
      ? plan.input
      : {};
  const appliedMemory = memoryTrace?.applied ?? [];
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
    const restaurantName = (output as z.output<typeof get_menu.outputSchema>)
      .restaurant.name;
    leadIn =
      shown.length === 1
        ? `Here is the matching option from ${restaurantName}:`
        : `Here are ${shown.length} options from ${restaurantName}:`;
  } else {
    const { label, suffix } = describeSearchFilters(filters);
    const noun = label ? `${label} ${countWord}` : countWord;
    leadIn = suffix
      ? `Here ${shown.length === 1 ? "is" : "are"} ${shown.length} ${noun} ${suffix}:`
      : `Here ${shown.length === 1 ? "is" : "are"} ${shown.length} ${noun} for you:`;
  }

  const choices = shown.map(({ dish, restaurant }) => {
    const details = describeDish(dish);
    return name === "get_menu"
      ? `• ${dish.name} · ${details}`
      : `• ${dish.name} — ${restaurant.name} · ${details}`;
  });

  const lines = [leadIn, ...choices];
  if (!filters.exclude_allergens?.length)
    lines.push("Catalogue tags are not a medical guarantee.");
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
      "Want to check one of these menus, add one to your cart, or narrow by budget, spice, or delivery time?",
    );
  } else if (plan.name === "get_menu" && plan.input.reference_dish_id) {
    lines.push("The cart is unchanged. Which option should replace your item?");
  } else if (shown.length > 1) {
    lines.push("Want to add one to your cart or filter this menu further?");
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

// A model decision is never sufficient authority for a pending write.
function approvesPending(text: string, pending: PendingApproval) {
  const normalized = text.trim().toLowerCase().replace(/[.!]+$/, "")
    .replace(/,?\s+please$/, "").replace(/\s+/g, " ");
  if (/^(yes|confirm|i confirm|approve|i approve|go ahead|do it|yes,? (confirm|go ahead|do it))$/.test(normalized)) return true;
  return pending.kind === "order_preview" &&
    /^(yes,? )?place (it|my order|the order)$/.test(normalized);
}

function pendingSwapChoice(text: string): 1 | 2 | 3 | null {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "")
    .replace(/\s+/g, " ");
  const numbered = /^(?:option\s+|#)?([123])$/.exec(normalized);
  if (numbered) return Number(numbered[1]) as 1 | 2 | 3;
  if (/^(?:the\s+)?first(?:\s+one)?$/.test(normalized)) return 1;
  if (/^(?:the\s+)?second(?:\s+one)?$/.test(normalized)) return 2;
  if (/^(?:the\s+)?third(?:\s+one)?$/.test(normalized)) return 3;
  return null;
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
        const userText = latestUserText(messages);
        if (thread.pendingApproval) {
          if (decision.action === "confirm_pending") {
            if (!approvesPending(userText, thread.pendingApproval)) {
              return { decision: { action: "decline_pending" } as const };
            }
          } else if (
            decision.action === "acknowledge" &&
            approvesPending(userText, thread.pendingApproval)
          ) {
            return { decision: { action: "confirm_pending" } as const };
          } else if (decision.action !== "decline_pending") {
            // A later "yes" must never apply to a question from an earlier topic.
            return {
              decision,
              thread: {
                ...thread,
                pendingApproval: null,
                pendingSwapDishId: null,
              },
            };
          }
        }
        if (thread.pendingSwapDishId) {
          const wantsAdd = /\badd\b/i.test(userText);
          const swapSource = thread.pendingSwapDishId;
          if (!wantsAdd && decision.action === "add_to_cart") {
            const chosenPos =
              decision.position ?? pendingSwapChoice(userText);
            const posId =
              chosenPos !== null
                ? (thread.displayed[chosenPos - 1]?.dishId ?? null)
                : null;
            const chosenDishId =
              decision.dish_id &&
              thread.displayed.some((item) => item.dishId === decision.dish_id)
                ? decision.dish_id
                : posId;
            if (chosenDishId) {
              return {
                decision: {
                  action: "update_cart",
                  operation: "swap",
                  dish_id: swapSource,
                  position: null,
                  replacement_dish_id: chosenDishId,
                  replacement_position:
                    chosenPos !== null && posId === chosenDishId
                      ? chosenPos
                      : null,
                  quantity: null,
                } as const,
                thread: { ...thread, pendingSwapDishId: null },
              };
            }
          }
          if (
            !wantsAdd &&
            (decision.action === "clarify" ||
              decision.action === "dish_reference" ||
              decision.action === "acknowledge")
          ) {
            const chosenPos = pendingSwapChoice(userText);
            const posId =
              chosenPos !== null
                ? (thread.displayed[chosenPos - 1]?.dishId ?? null)
                : null;
            if (chosenPos !== null && posId) {
              return {
                decision: {
                  action: "update_cart",
                  operation: "swap",
                  dish_id: swapSource,
                  position: null,
                  replacement_dish_id: posId,
                  replacement_position: chosenPos,
                  quantity: null,
                } as const,
                thread: { ...thread, pendingSwapDishId: null },
              };
            }
          }
          if (
            decision.action === "update_cart" &&
            decision.operation === "swap"
          ) {
            return {
              decision: {
                ...decision,
                dish_id: decision.dish_id ?? swapSource,
              },
              thread: { ...thread, pendingSwapDishId: null },
            };
          }
          return { decision, thread: { ...thread, pendingSwapDishId: null } };
        }
        return { decision };
      } catch {
        return { decision: null, failed: true, thread: {...thread,pendingApproval:null} };
      }
    })
    .addNode("apply", ({ decision, thread = emptyThread }, runtime) => {
      // A model may invent a valid catalogue ID after an empty menu.
      // Accept explicit IDs from this turn or a consistent displayed choice.
      function selectedDish(id: string | null, position: number | null) {
        if (position !== null) {
          const displayedId = thread.displayed[position - 1]?.dishId;
          return id && id !== displayedId ? null : displayedId ?? null;
        }
        if (!id) return null;
        if (thread.displayed.some((item) => item.dishId === id)) return id;
        const typed = latestUserText(runtime.context!.messages).toUpperCase().match(/\bD[0-9]{4}\b/g);
        return typed?.includes(id) ? id : null;
      }

      if (
        !decision ||
        decision.action === "acknowledge" ||
        decision.action === "greet" ||
        decision.action === "clarify" ||
        decision.action === "decline_pending"
      ) {
        return { plan: null, memoryToSave: null, directReply: null };
      }
      if (decision.action === "save_preference") {
        if (decision.reject_reason) {
          return {
            plan: null,
            memoryToSave: null,
            directReply: null,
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
            directReply: null,
          };
        }
        return { plan: null, memoryToSave: parsed.data, directReply: null };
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
          case "find_substitute":
            plan = { name: "find_substitute", request: decision };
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
                memoryToSave: null,
                directReply: null,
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
              name: "view_cart",
              input: view_cart.inputSchema.parse({}),
            };
            break;
          case "add_to_cart": {
            const targetId = selectedDish(decision.dish_id, decision.position);
            if (!targetId) {
              return {
                decision: { action: "clarify", topic: "reference" } as const,
                plan: null,
                memoryToSave: null,
                directReply: null,
              };
            }
            plan = {
              name: "add_to_cart",
              input: add_to_cart.inputSchema.parse({
                dish_id: targetId,
                quantity: decision.quantity ?? 1,
                idempotency_key: crypto.randomUUID(),
              }),
            };
            break;
          }
          case "update_cart": {
            if (decision.operation === "clear") {
              plan = {
                name: "update_cart",
                input: {
                  action: "clear",
                  idempotency_key: crypto.randomUUID(),
                },
              };
              break;
            }
            const resolvedDishId =
              decision.dish_id ??
              (decision.position !== null
                ? (thread.displayed[decision.position - 1]?.dishId ?? null)
                : null);
            const resolvedReplacementId =
              decision.operation === "swap"
                ? selectedDish(
                    decision.replacement_dish_id,
                    decision.replacement_position,
                  )
                : null;
            if (decision.operation === "swap" && !resolvedReplacementId) {
              return {
                decision: { action: "clarify", topic: "reference" } as const,
                plan: null,
                memoryToSave: null,
                directReply: null,
              };
            }
            if (decision.operation === "set_quantity" && !decision.quantity) {
              return {
                decision: { action: "clarify", topic: "reference" } as const,
                plan: null,
                memoryToSave: null,
                directReply: null,
              };
            }
            plan = {
              name: "update_cart_dynamic",
              operation: decision.operation,
              dishId: resolvedDishId,
              position: decision.position,
              replacementDishId: resolvedReplacementId,
              quantity: decision.quantity,
            };
            break;
          }
          case "preview_order":
            plan = {
              name: "preview_order",
              input: preview_order.inputSchema.parse({}),
            };
            break;
          case "confirm_pending": {
            const approval = thread.pendingApproval;
            if (!approval) {
              return {
                plan: null,
                memoryToSave: null,
                directReply: {
                  text: "There's nothing waiting for confirmation right now. What would you like to order or check?",
                },
              };
            }
            if (
              approval.kind === "order_preview" &&
              Date.parse(approval.expiresAt) <= Date.now()
            ) {
              return {
                plan: null,
                memoryToSave: null,
                directReply: {
                  text: "That order preview has expired. Say \"place my order\" to review a fresh quote.",
                  thread: { ...thread, pendingApproval: null },
                },
              };
            }
            plan = { name: "confirm_pending", approval };
            break;
          }
          case "track_order":
            plan = {
              name: "track_order",
              orderId: decision.order_id ?? thread.lastOrderId ?? null,
            };
            break;
          case "cancel_order":
            plan = {
              name: "request_cancel_order",
              orderId: decision.order_id ?? thread.lastOrderId ?? null,
            };
            break;
          case "get_order_history":
            plan = {
              name: "get_order_history",
              input: get_order_history.inputSchema.parse({
                limit: decision.limit ?? 10,
              }),
            };
            break;
        }
        return { plan, memoryToSave: null, directReply: null };
      } catch {
        return { plan: null, memoryToSave: null, directReply: null, failed: true };
      }
    })
    .addNode("save_memory", async ({ memoryToSave, thread = emptyThread }, runtime) => {
      const {
        messages,
        dependencies: { memory },
        signal,
      } = runtime.context!;
      const userText = latestUserText(messages);
      if (!memoryToSave) {
        const text =
          "I couldn't save that taste preference right now. Please try again later.";
        return {
          text,
          thread: {
            ...thread,
            recentTurns: appendRecentTurn(thread.recentTurns, userText, text),
          },
        };
      }
      if (!memory) {
        const text =
          "Taste memory is unavailable right now, so I didn't save that preference.";
        return {
          memoryTrace: {
            op: "save",
            status: "unavailable",
            count: 0,
            applied: [],
            durationMs: 0,
          },
          text,
          thread: {
            ...thread,
            recentTurns: appendRecentTurn(thread.recentTurns, userText, text),
          },
        };
      }
      const saved = await memory.saveTaste(memoryToSave, signal);
      if (!saved.ok) {
        const text =
          "I couldn't save that taste preference right now. Please try again later.";
        return {
          memoryTrace: saved.trace,
          text,
          thread: {
            ...thread,
            recentTurns: appendRecentTurn(thread.recentTurns, userText, text),
          },
        };
      }
      const text = `Saved your taste preference (${formatSavedTaste(memoryToSave)}) as a soft suggestion for future chats.`;
      return {
        memoryTrace: saved.trace,
        text,
        thread: {
          ...thread,
          recentTurns: appendRecentTurn(thread.recentTurns, userText, text),
        },
      };
    })
    .addNode(
      "respond",
      ({ decision, directReply, thread = emptyThread }, runtime) => {
        const userText = latestUserText(runtime.context!.messages);
        if (directReply) {
          const base = directReply.thread ?? thread;
          return {
            text: directReply.text,
            thread: {
              ...base,
              recentTurns: appendRecentTurn(
                base.recentTurns,
                userText,
                directReply.text,
              ),
            },
          };
        }
        if (decision?.action === "decline_pending") {
          const hadPending = Boolean(thread.pendingApproval);
          const text = hadPending
            ? "Okay, I cancelled that pending action. Nothing was changed."
            : "Got it.";
          return {
            text,
            thread: {
              ...thread,
              pendingApproval: null,
              pending: null,
              recentTurns: appendRecentTurn(thread.recentTurns, userText, text),
            },
          };
        }
        if (decision?.action === "save_preference" && decision.reject_reason) {
          const text = saveRejections[decision.reject_reason];
          return {
            text,
            thread: {
              ...thread,
              recentTurns: appendRecentTurn(thread.recentTurns, userText, text),
            },
          };
        }
        if (decision?.action === "greet") {
          return {
            text: greetingReply,
            thread: {
              ...thread,
              recentTurns: appendRecentTurn(
                thread.recentTurns,
                userText,
                greetingReply,
              ),
            },
          };
        }
        if (decision?.action === "clarify") {
          const text = questions[decision.topic];
          return {
            thread: {
              ...thread,
              pending: decision.topic,
              recentTurns: appendRecentTurn(thread.recentTurns, userText, text),
            },
            text,
          };
        }
        return {
          text: "Got it.",
          thread: {
            ...thread,
            recentTurns: appendRecentTurn(
              thread.recentTurns,
              userText,
              "Got it.",
            ),
          },
        };
      },
    )
    .addNode("execute", async ({ plan, thread = emptyThread }, runtime) => {
      const {
        messages,
        dependencies: { tools, memory, onToolCall, onToolResult },
        signal,
      } = runtime.context!;
      if (!plan) return { failed: true };

      let totalToolMs = 0;
      let calls = 0;
      type UncertainWrite =
        | {
            kind: "order";
            restaurantName: string;
            total: number;
            startedAt: number;
          }
        | { kind: "cancel"; orderId: string }
        | { kind: "cart" };
      const uncertainWrite: { current: UncertainWrite | null } = {
        current: null,
      };
      async function invokeTool<Name extends ToolName>(
        name: Name,
        input: z.output<(typeof genieToolSchemas)[Name]["inputSchema"]>,
      ) {
        signal.throwIfAborted();
        const callId = crypto.randomUUID();
        onToolCall?.(name, input, callId);
        const started = performance.now();
        calls += 1;
        let raw: unknown;
        try {
          raw = await tools[name](input, signal);
        } catch (error) {
          totalToolMs += Math.round(performance.now() - started);
          if (!signal.aborted) {
            onToolResult?.(
              name,
              {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: "Tool call was interrupted before returning a result.",
                  },
                ],
              },
              callId,
              true,
            );
          }
          throw error;
        }
        totalToolMs += Math.round(performance.now() - started);
        const err = readMcpError(raw);
        onToolResult?.(name, raw, callId, Boolean(err));
        return { raw, err };
      }

      try {
        signal.throwIfAborted();
        let activePlan: Plan = plan;
        if (activePlan.name === "find_substitute") {
          const request = activePlan.request;
          const { raw, err } = await invokeTool("view_cart", {});
          if (err) return { failed: true };
          const cart = view_cart.outputSchema.parse(raw);
          const line = request.dish_id
            ? cart.items.find((item) => item.dish_id === request.dish_id)
            : cart.items.length === 1
              ? cart.items[0]
              : undefined;
          if (!line || !cart.restaurant)
            return {
              directReply: {
                text: "Which item in your cart would you like to replace?",
                thread: { ...thread, pending: "reference" as const },
              },
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
            };
          const filters = applySearchChange(
            thread.search,
            "refine",
            [
              "query",
              "preference",
              "limit",
              ...(request.milder
                ? ["min_spice" as const, "preferred_spice" as const]
                : []),
            ],
            request.input,
          );
          activePlan = {
            name: "get_menu",
            input: get_menu.inputSchema.parse({
              ...filters,
              restaurant_id: cart.restaurant.id,
              reference_dish_id: line.dish_id,
              milder: request.milder,
            }),
          };
        }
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

        const handleCartMutationResult = (
          tool: "add_to_cart" | "update_cart",
          args: AddToCartArguments | UpdateCartArguments,
          raw: unknown,
          err: { code: string; message: string } | null,
        ) => {
          if (err) {
            if (
              err.code === "restaurant_switch_required" ||
              err.code === "budget_approval_required"
            ) {
              const kind =
                err.code === "restaurant_switch_required"
                  ? ("restaurant_switch" as const)
                  : ("budget_overrun" as const);
              const pendingApproval: PendingApproval =
                tool === "add_to_cart"
                  ? {
                      kind,
                      tool,
                      args: args as AddToCartArguments,
                      message: err.message,
                    }
                  : {
                      kind,
                      tool,
                      args: args as UpdateCartArguments,
                      message: err.message,
                    };
              return {
                toolLatencyMs: totalToolMs,
                toolCallCount: calls,
                directReply: {
                  text: `${err.message} Reply "yes" to approve this change, or "no" to keep your cart as is.`,
                  thread: {
                    ...thread,
                    pendingApproval,
                    pendingSwapDishId: null,
                    topic: "cart" as const,
                    pending: null,
                  },
                },
              };
            }
            return {
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              directReply: {
                text: err.message,
                thread: {
                  ...thread,
                  pendingApproval: null,
                  pendingSwapDishId: null,
                  pending: null,
                },
              },
            };
          }
          const parsed = view_cart.outputSchema.parse(raw);
          return {
            plan: activePlan,
            memoryTrace,
            toolLatencyMs: totalToolMs,
            toolCallCount: calls,
            result: { name: tool, output: parsed } as ToolResult,
          };
        };

        switch (activePlan.name) {
          case "search_restaurants": {
            const { raw, err } = await invokeTool(
              "search_restaurants",
              activePlan.input,
            );
            if (err) return { failed: true };
            return {
              plan: activePlan,
              memoryTrace,
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              result: {
                name: "search_restaurants",
                output: search_restaurants.outputSchema.parse(raw),
              },
            };
          }
          case "get_menu": {
            const { raw, err } = await invokeTool("get_menu", activePlan.input);
            if (err) return { failed: true };
            return {
              plan: activePlan,
              memoryTrace,
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              result: {
                name: "get_menu",
                output: get_menu.outputSchema.parse(raw),
              },
            };
          }
          case "view_cart": {
            const { raw, err } = await invokeTool(
              "view_cart",
              activePlan.input,
            );
            if (err) return { failed: true };
            return {
              plan: activePlan,
              memoryTrace,
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              result: {
                name: "view_cart",
                output: view_cart.outputSchema.parse(raw),
              },
            };
          }
          case "add_to_cart": {
            uncertainWrite.current = { kind: "cart" };
            const { raw, err } = await invokeTool(
              "add_to_cart",
              activePlan.input,
            );
            const outcome = handleCartMutationResult(
              "add_to_cart",
              activePlan.input,
              raw,
              err,
            );
            uncertainWrite.current = null;
            return outcome;
          }
          case "update_cart": {
            uncertainWrite.current = { kind: "cart" };
            const { raw, err } = await invokeTool(
              "update_cart",
              activePlan.input,
            );
            const outcome = handleCartMutationResult(
              "update_cart",
              activePlan.input,
              raw,
              err,
            );
            uncertainWrite.current = null;
            return outcome;
          }
          case "update_cart_dynamic": {
            let dishId = activePlan.dishId;
            if (!dishId) {
              const cartRead = await invokeTool("view_cart", {});
              if (cartRead.err) return { failed: true };
              const cart = view_cart.outputSchema.parse(cartRead.raw);
              if (!cart.items.length) {
                return {
                  toolLatencyMs: totalToolMs,
                  toolCallCount: calls,
                  directReply: {
                    text: "Your cart is empty — which dish would you like to add?",
                    thread: { ...thread, pending: "reference" as const },
                  },
                };
              }
              if (cart.items.length === 1) {
                dishId = cart.items[0]!.dish_id;
              } else {
                return {
                  toolLatencyMs: totalToolMs,
                  toolCallCount: calls,
                  directReply: {
                    text: "Which item in your cart would you like to update?",
                    thread: { ...thread, pending: "reference" as const },
                  },
                };
              }
            }
            let args: UpdateCartArguments;
            if (activePlan.operation === "remove") {
              args = {
                action: "remove",
                dish_id: dishId,
                idempotency_key: crypto.randomUUID(),
              };
            } else if (activePlan.operation === "swap") {
              if (!activePlan.replacementDishId || dishId === activePlan.replacementDishId) {
                return {
                  toolLatencyMs: totalToolMs,
                  toolCallCount: calls,
                  directReply: {
                    text: "Which replacement dish would you like to swap in?",
                    thread: { ...thread, pending: "reference" as const },
                  },
                };
              }
              args = {
                action: "swap",
                dish_id: dishId,
                replacement_dish_id: activePlan.replacementDishId,
                idempotency_key: crypto.randomUUID(),
              };
            } else {
              args = {
                action: "set_quantity",
                dish_id: dishId,
                quantity: activePlan.quantity!,
                idempotency_key: crypto.randomUUID(),
              };
            }
            uncertainWrite.current = { kind: "cart" };
            const { raw, err } = await invokeTool("update_cart", args);
            const outcome = handleCartMutationResult(
              "update_cart",
              args,
              raw,
              err,
            );
            uncertainWrite.current = null;
            return outcome;
          }
          case "preview_order": {
            const { raw, err } = await invokeTool("preview_order", {});
            if (err) {
              return {
                toolLatencyMs: totalToolMs,
                toolCallCount: calls,
                directReply: {
                  text: err.message,
                  thread: { ...thread, pendingApproval: null },
                },
              };
            }
            const preview = preview_order.outputSchema.parse(raw);
            return {
              plan: activePlan,
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              result: { name: "preview_order", output: preview },
            };
          }
          case "confirm_pending": {
            const { approval } = activePlan;
            if (approval.kind === "order_preview") {
              uncertainWrite.current = {
                kind: "order",
                restaurantName: approval.restaurantName,
                total: approval.total,
                startedAt: Date.now(),
              };
              const { raw, err } = await invokeTool("place_order", {
                confirmation_id: approval.confirmationId,
              });
              if (err) {
                uncertainWrite.current = null;
                return {
                  toolLatencyMs: totalToolMs,
                  toolCallCount: calls,
                  directReply: {
                    text: err.message,
                    thread: { ...thread, pendingApproval: null },
                  },
                };
              }
              const order = place_order.outputSchema.parse(raw);
              uncertainWrite.current = null;
              return {
                plan: activePlan,
                toolLatencyMs: totalToolMs,
                toolCallCount: calls,
                result: { name: "place_order", output: order },
              };
            }
            if (approval.kind === "cancel_order") {
              uncertainWrite.current = {
                kind: "cancel",
                orderId: approval.orderId,
              };
              const { raw, err } = await invokeTool("cancel_order", {
                order_id: approval.orderId,
              });
              if (err) {
                uncertainWrite.current = null;
                return {
                  toolLatencyMs: totalToolMs,
                  toolCallCount: calls,
                  directReply: {
                    text: err.message,
                    thread: {
                      ...thread,
                      pendingApproval: null,
                      topic: "order" as const,
                    },
                  },
                };
              }
              const cancelled = cancel_order.outputSchema.parse(raw);
              uncertainWrite.current = null;
              return {
                plan: activePlan,
                toolLatencyMs: totalToolMs,
                toolCallCount: calls,
                result: { name: "cancel_order", output: cancelled },
              };
            }
            const flag =
              approval.kind === "restaurant_switch"
                ? { allow_restaurant_switch: true as const }
                : { allow_budget_overrun: true as const };
            if (approval.tool === "add_to_cart") {
              const retryArgs: AddToCartArguments = {
                ...approval.args,
                ...flag,
                idempotency_key: crypto.randomUUID(),
              };
              uncertainWrite.current = { kind: "cart" };
              const { raw, err } = await invokeTool("add_to_cart", retryArgs);
              const outcome = handleCartMutationResult(
                "add_to_cart",
                retryArgs,
                raw,
                err,
              );
              uncertainWrite.current = null;
              return outcome;
            }
            const retryArgs = {
              ...approval.args,
              ...flag,
              idempotency_key: crypto.randomUUID(),
            } as UpdateCartArguments;
            uncertainWrite.current = { kind: "cart" };
            const { raw, err } = await invokeTool("update_cart", retryArgs);
            const outcome = handleCartMutationResult(
              "update_cart",
              retryArgs,
              raw,
              err,
            );
            uncertainWrite.current = null;
            return outcome;
          }
          case "track_order": {
            let orderId = activePlan.orderId;
            if (!orderId) {
              const historyRead = await invokeTool("get_order_history", {
                limit: 1,
              });
              if (historyRead.err) return { failed: true };
              const history = get_order_history.outputSchema.parse(
                historyRead.raw,
              );
              orderId = history.orders[0]?.order_id ?? null;
              if (!orderId) {
                return {
                  toolLatencyMs: totalToolMs,
                  toolCallCount: calls,
                  directReply: {
                    text: "You haven't placed any orders yet.",
                  },
                };
              }
            }
            const { raw, err } = await invokeTool("track_order", {
              order_id: orderId,
            });
            if (err) {
              return {
                toolLatencyMs: totalToolMs,
                toolCallCount: calls,
                directReply: { text: err.message },
              };
            }
            return {
              plan: activePlan,
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              result: {
                name: "track_order",
                output: track_order.outputSchema.parse(raw),
              },
            };
          }
          case "request_cancel_order": {
            let orderId = activePlan.orderId;
            if (!orderId) {
              const historyRead = await invokeTool("get_order_history", {
                limit: 1,
              });
              if (historyRead.err) return { failed: true };
              const history = get_order_history.outputSchema.parse(
                historyRead.raw,
              );
              orderId = history.orders[0]?.order_id ?? null;
              if (!orderId) {
                return {
                  toolLatencyMs: totalToolMs,
                  toolCallCount: calls,
                  directReply: {
                    text: "You don't have any orders to cancel.",
                  },
                };
              }
            }
            return {
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              directReply: {
                text: "Are you sure you want to cancel your order? Reply \"yes\" to cancel, or \"no\" to keep it.",
                thread: {
                  ...thread,
                  lastOrderId: orderId,
                  pendingApproval: { kind: "cancel_order", orderId },
                  topic: "order" as const,
                  pending: null,
                },
              },
            };
          }
          case "get_order_history": {
            const { raw, err } = await invokeTool(
              "get_order_history",
              activePlan.input,
            );
            if (err) return { failed: true };
            return {
              plan: activePlan,
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              result: {
                name: "get_order_history",
                output: get_order_history.outputSchema.parse(raw),
              },
            };
          }
        }
      } catch {
        const clearedThread: ThreadState = {
          ...thread,
          pendingApproval: null,
        };
        const pendingWrite = uncertainWrite.current;
        if (signal.aborted || !pendingWrite) {
          return {
            failed: true,
            thread: clearedThread,
            toolLatencyMs: totalToolMs,
            toolCallCount: calls,
          };
        }
        if (pendingWrite.kind === "order") {
          try {
            const historyRead = await invokeTool("get_order_history", {
              limit: 1,
            });
            if (!historyRead.err) {
              const history = get_order_history.outputSchema.parse(
                historyRead.raw,
              );
              const latest = history.orders[0];
              const placedAt = latest ? Date.parse(latest.placed_at) : NaN;
              if (
                latest &&
                latest.restaurant.name === pendingWrite.restaurantName &&
                latest.total === pendingWrite.total &&
                Number.isFinite(placedAt) &&
                placedAt >= pendingWrite.startedAt - 60_000
              ) {
                return {
                  toolLatencyMs: totalToolMs,
                  toolCallCount: calls,
                  directReply: {
                    text: `Your order at ${latest.restaurant.name} (₹${latest.total}) appears to be ${latest.status.toLowerCase().replaceAll("_", " ")}. I did not retry placement — say "track my order" for live status.`,
                    thread: {
                      ...clearedThread,
                      lastOrderId: latest.order_id,
                      topic: "order" as const,
                      pending: null,
                    },
                  },
                };
              }
            }
          } catch {
            // Fall through to safe check-before-retry guidance.
          }
          return {
            toolLatencyMs: totalToolMs,
            toolCallCount: calls,
            directReply: {
              text: "I couldn't confirm whether your order was placed, so I didn't retry it. Please check your order history and cart before ordering again.",
              thread: {
                ...clearedThread,
                topic: "order" as const,
                pending: null,
              },
            },
          };
        }
        if (pendingWrite.kind === "cancel") {
          try {
            const tracked = await invokeTool("track_order", {
              order_id: pendingWrite.orderId,
            });
            if (!tracked.err) {
              const order = track_order.outputSchema.parse(tracked.raw);
              return {
                toolLatencyMs: totalToolMs,
                toolCallCount: calls,
                directReply: {
                  text: `I couldn't confirm the cancellation response, so I checked your order instead. ${formatTrackingReply(order)}`,
                  thread: {
                    ...clearedThread,
                    lastOrderId: order.order_id,
                    topic: "order" as const,
                    pending: null,
                  },
                },
              };
            }
          } catch {
            // Fall through to safe check-before-retry guidance.
          }
          return {
            toolLatencyMs: totalToolMs,
            toolCallCount: calls,
            directReply: {
              text: "I couldn't confirm whether your order was cancelled, so I didn't retry it. Please check your order status before trying again.",
              thread: {
                ...clearedThread,
                topic: "order" as const,
                pending: null,
              },
            },
          };
        }
        try {
          const cartRead = await invokeTool("view_cart", {});
          if (!cartRead.err) {
            const cart = view_cart.outputSchema.parse(cartRead.raw);
            return {
              toolLatencyMs: totalToolMs,
              toolCallCount: calls,
              directReply: {
                text: `I couldn't confirm the cart update response, so I checked your current cart instead and did not retry.\n${formatCartLines(cart, "Your cart at")}`,
                thread: {
                  ...clearedThread,
                  topic: "cart" as const,
                  pending: null,
                },
              },
            };
          }
        } catch {
          // Fall through to safe check-before-retry guidance.
        }
        return {
          toolLatencyMs: totalToolMs,
          toolCallCount: calls,
          directReply: {
            text: "I couldn't confirm whether your cart update went through, so I didn't retry it. Please check your cart before trying again.",
            thread: {
              ...clearedThread,
              topic: "cart" as const,
              pending: null,
            },
          },
        };
      }
    })
    .addNode(
      "present",
      ({ result, plan, memoryTrace, thread = emptyThread }, runtime) => {
        if (!plan || !result || runtime.context!.signal.aborted)
          return { failed: true };
        const { text, displayed } = present(result, plan, memoryTrace);
        let nextApproval: PendingApproval | null =
          thread.pendingApproval ?? null;
        let nextLastOrderId: string | null = thread.lastOrderId ?? null;
        let nextTopic: ThreadState["topic"] = thread.topic;

        switch (result.name) {
          case "search_restaurants":
            nextTopic = "search";
            break;
          case "get_menu":
            nextTopic = "menu";
            break;
          case "view_cart":
            nextTopic = "cart";
            break;
          case "add_to_cart":
          case "update_cart":
            nextTopic = "cart";
            nextApproval = null;
            break;
          case "preview_order": {
            nextTopic = "cart";
            nextApproval = {
              kind: "order_preview",
              confirmationId: result.output.confirmation_id,
              restaurantName: result.output.restaurant.name,
              total: result.output.total,
              etaMinutes: result.output.eta_minutes,
              expiresAt: result.output.expires_at,
              stage: 1,
              doubleConfirmationRequired:
                result.output.double_confirmation_required,
            };
            break;
          }
          case "place_order": {
            nextTopic = "order";
            if (
              result.output.status === "additional_confirmation_required" &&
              result.output.confirmation_id &&
              result.output.expires_at
            ) {
              const previous =
                thread.pendingApproval?.kind === "order_preview"
                  ? thread.pendingApproval
                  : null;
              nextApproval = {
                kind: "order_preview",
                confirmationId: result.output.confirmation_id,
                restaurantName: previous?.restaurantName ?? "your restaurant",
                total: result.output.total,
                etaMinutes: previous?.etaMinutes ?? 0,
                expiresAt: result.output.expires_at,
                stage: 2,
                doubleConfirmationRequired: true,
              };
            } else {
              nextApproval = null;
              nextLastOrderId = result.output.order_id ?? nextLastOrderId;
            }
            break;
          }
          case "track_order":
          case "cancel_order":
            nextTopic = "order";
            nextLastOrderId = result.output.order_id;
            if (result.name === "cancel_order") nextApproval = null;
            break;
          case "get_order_history":
            nextTopic = "order";
            if (result.output.orders[0]?.order_id) {
              nextLastOrderId = result.output.orders[0].order_id;
            }
            break;
        }

        const nextPendingSwapDishId =
          result.name === "get_menu" &&
          plan.name === "get_menu" &&
          plan.input.reference_dish_id &&
          displayed.length > 0
            ? plan.input.reference_dish_id
            : null;

        return {
          text,
          thread: {
            search:
              plan.name === "search_restaurants" ? plan.input : thread.search,
            displayed:
              result.name === "search_restaurants" ||
              result.name === "get_menu"
                ? displayed
                : thread.displayed,
            topic: nextTopic,
            pending: null,
            pendingApproval: nextApproval,
            pendingSwapDishId: nextPendingSwapDishId,
            lastOrderId: nextLastOrderId,
            recentTurns: appendRecentTurn(
              thread.recentTurns,
              latestUserText(runtime.context!.messages),
              text,
            ),
          },
        };
      },
    )
    .addEdge(START, "interpret")
    .addEdge("interpret", "apply")
    .addConditionalEdges(
      "apply",
      ({ failed, directReply, plan, memoryToSave }) =>
        failed
          ? END
          : directReply
            ? "respond"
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
      ({ failed, directReply }) =>
        failed ? END : directReply ? "respond" : "present",
      [END, "respond", "present"],
    )
    .addEdge("present", END)
    .compile({ checkpointer });

  return async (
    messages: Messages,
    dependencies: Dependencies,
    signal: AbortSignal,
    threadId?: string,
  ) => {
    let outcome: Awaited<ReturnType<typeof graph.invoke>>;
    try {
      outcome = await graph.invoke(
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
    } catch (error) {
      if (checkpointer && threadId) {
        try {
          const configurable = { thread_id: threadId };
          const snapshot = await graph.getState({ configurable });
          const current = (
            snapshot?.values as { thread?: ThreadState } | undefined
          )?.thread;
          if (current?.pendingApproval) {
            await graph.updateState(
              { configurable },
              { thread: { ...current, pendingApproval: null } },
            );
          }
        } catch {
          // Preserve the original interruption/invocation error.
        }
      }
      throw error;
    }
    const { text, result, memoryTrace, toolLatencyMs, toolCallCount, failed } =
      outcome;
    if (failed) throw new Error("Genie turn failed");
    return {
      text,
      result,
      memoryTrace: memoryTrace ?? null,
      toolLatencyMs: toolLatencyMs ?? 0,
      toolCallCount: toolCallCount ?? 0,
    };
  };
}
