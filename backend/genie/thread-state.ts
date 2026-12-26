import { z } from "zod";
import { searchArgumentsSchema } from "../contracts/search";

export const searchField = searchArgumentsSchema.keyof();
type SearchField = z.infer<typeof searchField>;
type SearchFilters = z.output<typeof searchArgumentsSchema>;

export const topics = [
  "food",
  "restaurant",
  "reference",
  "capability",
] as const;
export type ThreadState = {
  search: SearchFilters | null;
  displayed: {
    dishId: string;
    dishName: string;
    restaurantId: string;
    restaurantName: string;
  }[];
  topic: "search" | "menu" | "cart" | null;
  pending: (typeof topics)[number] | null;
};

export const emptyThread: ThreadState = {
  search: null,
  displayed: [],
  topic: null,
  pending: null,
};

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
