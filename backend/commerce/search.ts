import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import {
  dishMatchSchema,
  searchArgumentsSchema,
  searchResultsSchema,
} from "../contracts/search";
import { openDatabase } from "../db/client";
import { indexVersion } from "../db/dish-index";
import { dishEmbeddings, dishes, restaurants } from "../db/schema";
import {
  dishEtaMinutes,
  eligibleDishConditions,
  OrderingConstraintError,
  resolveOrderingConstraints,
} from "./checks";
import { readOrderingProfile } from "./profile";
import { encodeQuery } from "./query-embedding";
import { createQueryEmbeddingCache } from "./query-embedding-cache";
import {
  filterMixedCandidates,
  mergeHybridResults,
  rankKeywordCandidates,
  rankSearchResults,
} from "./search-ranking";
import { routeSearchQuery } from "./search-routing";

const lookupQueryEmbedding = createQueryEmbeddingCache(encodeQuery);

const candidateSchema = dishMatchSchema.omit({ id: true, name: true }).extend({
  dish_id: z.string(),
  dish_name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  restaurant_rating: z.number().min(0).max(5),
  cuisine: z.string(),
  city: z.string(),
});

export async function searchRestaurants(
  userId: string,
  input: unknown,
  scope?: { restaurantId: string; connection: ReturnType<typeof openDatabase> },
) {
  const mode = process.env.RETRIEVAL_MODE ?? "sql";
  if (mode !== "sql" && mode !== "hybrid") {
    throw new Error("Unsupported restaurant retrieval mode");
  }
  const { diet, exclude_allergens, max_total, max_eta_minutes, ...options } =
    searchArgumentsSchema.parse(input);
  const routing =
    mode === "hybrid"
      ? routeSearchQuery(options.query, options.preference)
      : undefined;
  const connection =
    scope?.connection ?? openDatabase(process.env.DATABASE_URL);
  const { db, close } = connection;
  try {
    const profile = await readOrderingProfile(userId, connection);
    if (!profile)
      throw new OrderingConstraintError(
        "Save an ordering profile before searching",
      );
    const constraints = resolveOrderingConstraints(profile, {
      diet,
      exclude_allergens,
      max_total,
      max_eta_minutes,
    });
    const eligibleRows = db
      .select({
        dish_id: dishes.id,
        dish_name: dishes.name,
        price: dishes.price,
        spice_level: dishes.spice_level,
        veg_type: dishes.veg_type,
        jain_friendly: dishes.jain_friendly,
        allergens: dishes.allergens,
        eta_minutes: dishEtaMinutes(constraints.destination),
        restaurant_id: restaurants.id,
        restaurant_name: restaurants.name,
        restaurant_rating: restaurants.rating,
        cuisine: restaurants.cuisine,
        city: restaurants.city,
      })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurant_id, restaurants.id))
      .where(
        and(
          eligibleDishConditions(constraints),
          scope ? eq(restaurants.id, scope.restaurantId) : undefined,
          options.cuisine === undefined
            ? undefined
            : eq(
                sql`lower(${restaurants.cuisine})`,
                options.cuisine.toLowerCase(),
              ),
          options.min_rating === undefined
            ? undefined
            : gte(restaurants.rating, options.min_rating),
          options.dish_type === undefined
            ? undefined
            : eq(dishes.veg_type, options.dish_type),
          options.min_spice === undefined
            ? undefined
            : gte(dishes.spice_level, options.min_spice),
          options.max_spice === undefined
            ? undefined
            : lte(dishes.spice_level, options.max_spice),
        ),
      );
    const route = routing?.route;
    const requiredKeywords =
      routing && "requiredKeywords" in routing
        ? (routing.requiredKeywords ?? [])
        : [];
    const query = options.preference
      ? [options.query, options.preference].filter(Boolean).join(" ")
      : options.query;
    if (!query || (route !== "semantic" && route !== "mixed")) {
      const results = rankSearchResults(
        candidateSchema.array().parse(await eligibleRows),
        options,
      );
      return {
        results: searchResultsSchema.parse(results),
        retrieval: route ? { route, source: "sql" } : undefined,
      };
    }

    // Start inference while PostgreSQL reads eligible keyword candidates.
    const [rawRows, { vector: embedding, cache, embedding_calls }] =
      await Promise.all([
        eligibleRows,
        lookupQueryEmbedding(query, indexVersion),
      ]);
    const rows = candidateSchema.array().parse(rawRows);
    const eligible =
      route === "mixed" && !options.preference
        ? filterMixedCandidates(rows, requiredKeywords)
        : rows;
    const keywordOptions =
      route === "mixed"
        ? { ...options, query: requiredKeywords.join(" ") }
        : options;
    const ranked = rankKeywordCandidates(eligible, keywordOptions);
    const keyword = ranked.slice(0, 30);
    if (!(options.preference ? ranked : eligible).length) {
      return {
        results: searchResultsSchema.parse({ restaurants: [] }),
        retrieval: { route, source: "sql", cache, embedding_calls },
      };
    }
    const byId = new Map(
      (options.preference ? ranked : eligible).map((row) => [row.dish_id, row]),
    );
    let nearest: { id: string }[] = [];
    if (embedding) {
      const distance = sql<number>`${dishEmbeddings.embedding}
        OPERATOR(extensions.<=>) ${JSON.stringify(embedding)}::extensions.vector`;
      nearest = await db
        .select({ id: dishEmbeddings.dish_id })
        .from(dishEmbeddings)
        .where(
          and(
            eq(dishEmbeddings.model_version, indexVersion),
            inArray(dishEmbeddings.dish_id, [...byId.keys()]),
          ),
        )
        .orderBy(asc(distance), asc(dishEmbeddings.dish_id))
        .limit(30)
        .catch(() => []);
    }
    const vector = nearest.flatMap(({ id }) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
    const results = vector.length
      ? mergeHybridResults(keyword, vector, options.limit, options.sort_by)
      : rankSearchResults(eligible, keywordOptions);
    const retrieval = vector.length
      ? { route, source: "hybrid", cache, embedding_calls }
      : { route, source: "sql", degraded: true, cache, embedding_calls };
    return { results: searchResultsSchema.parse(results), retrieval };
  } finally {
    if (!scope) await close();
  }
}
