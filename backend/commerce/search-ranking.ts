import type { z } from "zod";
import type { dishMatchSchema, SearchArguments } from "../contracts/search";

import { searchWords } from "./search-words";

export const sqlRanking = Object.freeze({
  keyword: 60,
  rating: 15,
  spice: 10,
  price: 8,
  eta: 7,
  priceReferenceInr: 500,
  etaReferenceMinutes: 60,
  defaultRestaurantLimit: 3,
  dishesPerRestaurant: 3,
});

export type SearchCandidate = Omit<
  z.input<typeof dishMatchSchema>,
  "id" | "name"
> & {
  restaurant_id: string;
  restaurant_name: string;
  restaurant_rating: number;
  cuisine: string;
  city: string;
  dish_id: string;
  dish_name: string;
};

function scoreCandidate(
  row: SearchCandidate,
  terms: string[],
  preferredSpice?: number,
) {
  let relevance = 0;
  if (terms.length) {
    const dish = new Set(searchWords(row.dish_name));
    const other = new Set(searchWords(`${row.restaurant_name} ${row.cuisine}`));
    if (terms.some((term) => !dish.has(term) && !other.has(term))) return null;
    relevance =
      0.5 +
      (0.5 * terms.filter((term) => dish.has(term)).length) / terms.length;
  }

  const spiceFit =
    preferredSpice === undefined
      ? 0
      : 1 - Math.abs(row.spice_level - preferredSpice) / 5;
  return (
    sqlRanking.keyword * relevance +
    (sqlRanking.rating * row.restaurant_rating) / 5 +
    sqlRanking.spice * spiceFit +
    sqlRanking.price / (1 + row.price / sqlRanking.priceReferenceInr) +
    sqlRanking.eta / (1 + row.eta_minutes / sqlRanking.etaReferenceMinutes)
  );
}

type RestaurantMatch = {
  id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  dishes: z.input<typeof dishMatchSchema>[];
};

function groupRankedDishes(
  rows: readonly SearchCandidate[],
  limit: number = sqlRanking.defaultRestaurantLimit,
) {
  const groups = new Map<string, RestaurantMatch>();
  for (const row of rows) {
    let group = groups.get(row.restaurant_id);
    if (!group) {
      if (groups.size >= limit) continue;
      group = {
        id: row.restaurant_id,
        name: row.restaurant_name,
        cuisine: row.cuisine,
        city: row.city,
        rating: row.restaurant_rating,
        dishes: [],
      };
      groups.set(group.id, group);
    }
    if (group.dishes.length < sqlRanking.dishesPerRestaurant) {
      group.dishes.push({
        id: row.dish_id,
        name: row.dish_name,
        price: row.price,
        eta_minutes: row.eta_minutes,
        spice_level: row.spice_level,
        veg_type: row.veg_type,
        jain_friendly: row.jain_friendly,
        allergens: row.allergens,
      });
    }
  }
  return { restaurants: [...groups.values()] };
}

function comparePreference(
  a: SearchCandidate,
  b: SearchCandidate,
  sort?: SearchArguments["sort_by"],
) {
  if (sort === "price") return a.price - b.price;
  if (sort === "eta") return a.eta_minutes - b.eta_minutes;
  return 0;
}

function compareIds(a: SearchCandidate, b: SearchCandidate) {
  return (
    a.restaurant_id.localeCompare(b.restaurant_id) ||
    a.dish_id.localeCompare(b.dish_id)
  );
}

// Only pass candidates that have already satisfied the SQL hard filters.
export function rankKeywordCandidates(
  rows: readonly SearchCandidate[],
  options: SearchArguments,
) {
  const terms = [...new Set(searchWords(options.query ?? ""))];
  if (options.query && !terms.length) return [];
  return rows
    .flatMap((row) => {
      const score = scoreCandidate(row, terms, options.preferred_spice);
      return score === null ? [] : [{ row, score }];
    })
    .sort(
      (a, b) =>
        comparePreference(a.row, b.row, options.sort_by) ||
        b.score - a.score ||
        compareIds(a.row, b.row),
    )
    .map(({ row }) => row);
}

export function rankSearchResults(
  rows: readonly SearchCandidate[],
  options: SearchArguments,
) {
  return groupRankedDishes(rankKeywordCandidates(rows, options), options.limit);
}

export function filterMixedCandidates(
  rows: readonly SearchCandidate[],
  keywords: readonly string[],
) {
  return rows.filter((row) => {
    let required = ` ${keywords.join(" ")} `;
    // Separate full venue and multiword cuisine names from dish requirements.
    for (const label of [row.restaurant_name, row.cuisine]) {
      const phrase = searchWords(label);
      if (phrase.length > 1)
        required = required.replace(` ${phrase.join(" ")} `, " ");
    }
    const dishTerms = new Set(searchWords(row.dish_name));
    return searchWords(required).every((word) => dishTerms.has(word));
  });
}

export function mergeHybridResults(
  keyword: readonly SearchCandidate[],
  vector: readonly SearchCandidate[],
  limit?: number,
  sort?: SearchArguments["sort_by"],
) {
  const scores = new Map<string, { row: SearchCandidate; score: number }>();
  for (const candidates of [keyword, vector]) {
    for (const [index, row] of candidates.entries()) {
      const previous = scores.get(row.dish_id);
      // Reciprocal rank fusion gives both ranked lists equal weight.
      scores.set(row.dish_id, {
        row: previous?.row ?? row,
        score: (previous?.score ?? 0) + 1 / (60 + index + 1),
      });
    }
  }
  const ranked = [...scores.values()].sort(
    (a, b) =>
      comparePreference(a.row, b.row, sort) ||
      b.score - a.score ||
      compareIds(a.row, b.row),
  );
  return groupRankedDishes(
    ranked.map(({ row }) => row),
    limit,
  );
}
