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
  dishOnlyTerms = false,
) {
  let relevance = 0;
  if (terms.length) {
    const dish = new Set(searchWords(row.dish_name));
    if (dishOnlyTerms) {
      if (terms.some((term) => !dish.has(term))) return null;
      relevance = 1;
    } else {
      const other = new Set(
        searchWords(`${row.restaurant_name} ${row.cuisine}`),
      );
      if (terms.some((term) => !dish.has(term) && !other.has(term)))
        return null;
      relevance =
        0.5 +
        (0.5 * terms.filter((term) => dish.has(term)).length) / terms.length;
    }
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
  total_matches: number;
  has_more: boolean;
};

export function groupRankedDishes(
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
        total_matches: 0,
        has_more: false,
      };
      groups.set(group.id, group);
    }
    group.total_matches += 1;
    if (group.dishes.length < sqlRanking.dishesPerRestaurant) {
      group.dishes.push({
        id: row.dish_id,
        restaurant_id: row.restaurant_id,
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
  for (const group of groups.values()) {
    group.has_more = group.total_matches > group.dishes.length;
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
  const dishOnlyTerms = Boolean(options.restaurant_name);
  return rows
    .flatMap((row) => {
      const score = scoreCandidate(
        row,
        terms,
        options.preferred_spice,
        dishOnlyTerms,
      );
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

function stripWordPhrase(
  words: readonly string[],
  phrase: readonly string[],
): string[] {
  if (!phrase.length || phrase.length > words.length) return [...words];
  const result: string[] = [];
  for (let i = 0; i < words.length;) {
    const matches =
      i + phrase.length <= words.length &&
      phrase.every((token, offset) => words[i + offset] === token);
    if (matches) {
      i += phrase.length;
    } else {
      result.push(words[i]!);
      i += 1;
    }
  }
  return result;
}

export function filterMixedCandidates(
  rows: readonly SearchCandidate[],
  keywords: readonly string[],
) {
  return rows.filter((row) => {
    let required = keywords.flatMap((word) => searchWords(word));
    // Separate full venue names and multiword cuisine phrases from dish
    // requirements while keeping single-word cuisines (e.g. "Biryani") strict.
    const venuePhrase = searchWords(row.restaurant_name);
    if (venuePhrase.length) {
      required = stripWordPhrase(required, venuePhrase);
    }
    const cuisinePhrase = searchWords(row.cuisine);
    if (cuisinePhrase.length > 1) {
      required = stripWordPhrase(required, cuisinePhrase);
    }
    const dishTerms = new Set(searchWords(row.dish_name));
    return required.every((word) => dishTerms.has(word));
  });
}

export function mergeHybridResults(
  keyword: readonly SearchCandidate[],
  vector: readonly SearchCandidate[],
  limit?: number,
  sort?: SearchArguments["sort_by"],
  vectorWeight = 1,
) {
  const scores = new Map<string, { row: SearchCandidate; score: number }>();
  for (const [candidates, weight] of [
    [keyword, 1],
    [vector, vectorWeight],
  ] as const) {
    for (const [index, row] of candidates.entries()) {
      const previous = scores.get(row.dish_id);
      // Reciprocal rank fusion defaults to equal weights.
      scores.set(row.dish_id, {
        row: previous?.row ?? row,
        score: (previous?.score ?? 0) + weight / (60 + index + 1),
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

// The caller supplies SQL-eligible rows. A reference is evidence for similarity,
// never an additional candidate or an exception to literal requirements.
export function rankSubstitutes(
  rows: readonly SearchCandidate[],
  reference: Pick<
    SearchCandidate,
    "dish_id" | "restaurant_id" | "dish_name" | "spice_level" | "veg_type"
  >,
  options: SearchArguments,
  nearest: readonly string[],
) {
  const positions = new Map(nearest.map((id, i) => [id, i]));
  const words = new Set(searchWords(reference.dish_name));
  const distance = (row: SearchCandidate) =>
    positions.get(row.dish_id) ??
    nearest.length +
      (row.veg_type === reference.veg_type ? 0 : 12) +
      (searchWords(row.dish_name).some((word) => words.has(word)) ? 0 : 6) +
      Math.abs(row.spice_level - reference.spice_level);
  return rankKeywordCandidates(
    rows.filter(
      (r) =>
        r.restaurant_id === reference.restaurant_id &&
        r.dish_id !== reference.dish_id,
    ),
    options,
  ).sort(
    (a, b) =>
      comparePreference(a, b, options.sort_by) || distance(a) - distance(b),
  );
}

// Only communicate limits for one jointly feasible request. Never return a
// dish, ID or orderable suggestion from the diagnostic query.
export function requiredChanges(
  rows: readonly SearchCandidate[],
  options: SearchArguments,
) {
  const budget = options.max_total,
    eta = options.max_eta_minutes;
  const terms = searchWords(options.query ?? "");
  if (options.query && !terms.length) return;
  const dishOnlyTerms = Boolean(options.restaurant_name);
  const pairs = rows
    .filter((row) => {
      const words = new Set(
        searchWords(
          dishOnlyTerms
            ? row.dish_name
            : [row.dish_name, row.restaurant_name, row.cuisine].join(" "),
        ),
      );
      return terms.every((term) => words.has(term));
    })
    .map((row) => ({
      ...(budget !== undefined && row.price > budget
        ? { max_total: row.price }
        : {}),
      ...(eta !== undefined && row.eta_minutes > eta
        ? { max_eta_minutes: row.eta_minutes }
        : {}),
    }));
  const best = pairs.sort(
    (a, b) =>
      Object.keys(a).length - Object.keys(b).length ||
      (a.max_total ?? 0) - (b.max_total ?? 0) ||
      (a.max_eta_minutes ?? 0) - (b.max_eta_minutes ?? 0),
  )[0];
  return best && Object.keys(best).length ? best : undefined;
}
