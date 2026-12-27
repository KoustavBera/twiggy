import { z } from "zod";
import {
  type AddToCartArguments,
  type UpdateCartArguments,
} from "../contracts/cart";
import { searchArgumentsSchema, searchFieldsSchema } from "../contracts/search";

export const searchField = searchFieldsSchema.keyof();
type SearchField = z.infer<typeof searchField>;
type SearchFilters = z.output<typeof searchArgumentsSchema>;

export const topics = [
  "food",
  "restaurant",
  "reference",
  "capability",
  "order",
] as const;

export type PendingApproval =
  | {
      kind: "order_preview";
      confirmationId: string;
      restaurantName: string;
      total: number;
      etaMinutes: number;
      expiresAt: string;
      stage: 1 | 2;
      doubleConfirmationRequired: boolean;
    }
  | {
      kind: "cancel_order";
      orderId: string;
    }
  | {
      kind: "restaurant_switch" | "budget_overrun";
      tool: "add_to_cart";
      args: AddToCartArguments;
      message: string;
    }
  | {
      kind: "restaurant_switch" | "budget_overrun";
      tool: "update_cart";
      args: UpdateCartArguments;
      message: string;
    };

export type RecentTurn = {
  role: "user" | "assistant";
  text: string;
};

const uuidPattern =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function compactTurnText(raw: string, maxChars: number): string {
  const cleaned = raw
    .replace(uuidPattern, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxChars
    ? `${cleaned.slice(0, maxChars - 1).trimEnd()}…`
    : cleaned;
}

/**
 * Strips bulleted dish/allergen rows from structured replies so recent-turn
 * context stays compact (~60–100 tokens) and free of catalogue prose/tags.
 */
function compactAssistantText(raw: string): string {
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        Boolean(line) &&
        !line.startsWith("•") &&
        !/catalogue tags are not a medical guarantee/i.test(line) &&
        !/allergen note:/i.test(line) &&
        !/heads up:/i.test(line),
    );
  const summary =
    lines.length <= 2
      ? lines.join(" ")
      : `${lines[0]} ${lines[lines.length - 1]}`;
  return compactTurnText(summary, 180);
}

export function appendRecentTurn(
  previous: readonly RecentTurn[] | undefined,
  userText: string,
  assistantText: string,
  maxMessages = 4,
): RecentTurn[] {
  const next: RecentTurn[] = [
    ...(previous ?? []),
    ...(userText.trim()
      ? [{ role: "user" as const, text: compactTurnText(userText, 120) }]
      : []),
    ...(assistantText.trim()
      ? [
          {
            role: "assistant" as const,
            text: compactAssistantText(assistantText),
          },
        ]
      : []),
  ];
  return next.slice(-maxMessages);
}

export type DisplayedDish = {
  dishId: string;
  dishName: string;
  restaurantId: string;
  restaurantName: string;
  price?: number;
  etaMinutes?: number;
  spiceLevel?: number;
  vegType?: "veg" | "egg" | "nonveg";
  jainFriendly?: boolean;
};

export type RecentOrder = {
  orderId: string;
  restaurantName: string;
  total: number;
  status: string;
  placedAt: string;
};

export type ThreadState = {
  search: SearchFilters | null;
  displayed: DisplayedDish[];
  activeRestaurant?: { id: string; name: string } | null;
  topic: "search" | "menu" | "cart" | "order" | null;
  pending: (typeof topics)[number] | null;
  pendingApproval?: PendingApproval | null;
  pendingSwapDishId?: string | null;
  lastOrderId?: string | null;
  recentOrders?: RecentOrder[];
  recentTurns?: RecentTurn[];
};

export const emptyThread: ThreadState = {
  search: null,
  displayed: [],
  activeRestaurant: null,
  topic: null,
  pending: null,
  pendingApproval: null,
  pendingSwapDishId: null,
  lastOrderId: null,
  recentOrders: [],
  recentTurns: [],
};

/**
 * Produces a model-safe copy of ThreadState that never exposes raw checkout
 * confirmation IDs or internal approval arguments to the LLM.
 */
export function summarizeThreadForModel(thread: ThreadState) {
  const approval = thread.pendingApproval ?? null;
  let pendingApproval: Record<string, unknown> | null = null;
  if (approval) {
    if (approval.kind === "order_preview") {
      pendingApproval = {
        kind: "order_preview",
        restaurantName: approval.restaurantName,
        total: approval.total,
        etaMinutes: approval.etaMinutes,
        expiresAt: approval.expiresAt,
        stage: approval.stage,
        doubleConfirmationRequired: approval.doubleConfirmationRequired,
      };
    } else if (approval.kind === "cancel_order") {
      pendingApproval = { kind: "cancel_order" };
    } else {
      pendingApproval = {
        kind: approval.kind,
        tool: approval.tool,
        message: approval.message,
      };
    }
  }
  return {
    search: thread.search,
    displayed: thread.displayed,
    activeRestaurant: thread.activeRestaurant ?? null,
    topic: thread.topic,
    pending: thread.pending,
    pendingApproval,
    pendingSwap: Boolean(thread.pendingSwapDishId),
    hasLastOrder: Boolean(thread.lastOrderId),
    recentOrders: (thread.recentOrders ?? []).map((order, index) => ({
      position: index + 1,
      restaurantName: order.restaurantName,
      total: order.total,
      status: order.status,
      placedAt: order.placedAt,
    })),
    recentTurns: thread.recentTurns ?? [],
  };
}

export function applySearchChange(
  previous: SearchFilters | null,
  change: "new" | "refine",
  remove: SearchField[],
  set: SearchFilters,
) {
  const filters = change === "refine" ? { ...previous } : {};
  for (const field of remove) delete filters[field];

  if (set.exclude_allergens && filters.exclude_allergens) {
    filters.exclude_allergens = [
      ...new Set([...filters.exclude_allergens, ...set.exclude_allergens]),
    ];
    set = { ...set, exclude_allergens: filters.exclude_allergens };
  }
  Object.assign(filters, set);
  if ((filters.min_spice ?? 0) > (filters.max_spice ?? 5)) {
    if (set.min_spice !== undefined && set.max_spice === undefined) {
      delete filters.max_spice;
    } else if (set.max_spice !== undefined && set.min_spice === undefined) {
      delete filters.min_spice;
    } else {
      throw new Error("Conflicting heat requirements");
    }
  }
  if (
    filters.preferred_spice !== undefined &&
    (filters.preferred_spice < (filters.min_spice ?? 0) ||
      filters.preferred_spice > (filters.max_spice ?? 5))
  ) {
    delete filters.preferred_spice;
  }
  return searchArgumentsSchema.parse(filters);
}
