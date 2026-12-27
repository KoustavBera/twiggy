import { z } from "zod";
import {
  type AddToCartArguments,
  type UpdateCartArguments,
} from "../contracts/cart";
import { searchArgumentsSchema } from "../contracts/search";

export const searchField = searchArgumentsSchema.keyof();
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

export type ThreadState = {
  search: SearchFilters | null;
  displayed: {
    dishId: string;
    dishName: string;
    restaurantId: string;
    restaurantName: string;
  }[];
  topic: "search" | "menu" | "cart" | "order" | null;
  pending: (typeof topics)[number] | null;
  pendingApproval?: PendingApproval | null;
  pendingSwapDishId?: string | null;
  lastOrderId?: string | null;
};

export const emptyThread: ThreadState = {
  search: null,
  displayed: [],
  topic: null,
  pending: null,
  pendingApproval: null,
  pendingSwapDishId: null,
  lastOrderId: null,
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
    topic: thread.topic,
    pending: thread.pending,
    pendingApproval,
    pendingSwap: Boolean(thread.pendingSwapDishId),
    hasLastOrder: Boolean(thread.lastOrderId),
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
