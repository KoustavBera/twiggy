import { and, asc, eq, gte, ne, lt, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import {
  dishMatchSchema,
  searchArgumentsSchema,
  searchResultsSchema,
} from "../contracts/search";
import { openDatabase } from "../db/client";
import { indexVersion } from "../db/dish-index";
import { carts, dishEmbeddings, dishes, restaurants } from "../db/schema";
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
  groupRankedDishes,
  filterMixedCandidates,
  mergeHybridResults,
  rankKeywordCandidates,
  rankSearchResults,
  rankSubstitutes,
  requiredChanges,
} from "./search-ranking";
import { routeSearchQuery } from "./search-routing";
import { searchWords } from "./search-words";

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
  scope?: {
    restaurantId: string;
    referenceId?: string;
    milder?: boolean;
    connection: ReturnType<typeof openDatabase>;
  },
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
    const referenceRow = scope?.referenceId
      ? (
          await db
            .select({
              dish_id: dishes.id,
              restaurant_id: dishes.restaurant_id,
              dish_name: dishes.name,
              veg_type: dishes.veg_type,
              spice_level: dishes.spice_level,
            })
            .from(dishes)
            .where(
              and(
                eq(dishes.id, scope.referenceId),
                eq(dishes.restaurant_id, scope.restaurantId),
              ),
            )
        )[0]
      : undefined;
    const reference = referenceRow
      ? candidateSchema
          .pick({
            dish_id: true,
            restaurant_id: true,
            dish_name: true,
            veg_type: true,
            spice_level: true,
          })
          .parse(referenceRow)
      : undefined;
    if (scope?.referenceId && !reference)
      throw new OrderingConstraintError(
        "Reference dish does not belong to this restaurant.",
      );
    if (reference) {
      const [cart] = await db
        .select({ constraints: carts.constraints, snapshot: carts.snapshot })
        .from(carts)
        .where(eq(carts.userId, userId));
      const line = cart?.snapshot.items.find(
        (i) => i.dish_id === reference.dish_id,
      );
      if (cart && line) {
        const active = cart.constraints;
        const diets = ["jain", "veg", "eggetarian", "nonveg"];
        if (
          active.diet &&
          diets.indexOf(active.diet) < diets.indexOf(constraints.diet)
        )
          constraints.diet = active.diet;
        constraints.allergens = [
          ...new Set([
            ...constraints.allergens,
            ...(active.exclude_allergens ?? []),
          ]),
        ];
        if (active.max_eta_minutes !== undefined)
          constraints.max_eta_minutes = Math.min(
            constraints.max_eta_minutes ?? Infinity,
            active.max_eta_minutes,
          );
        if (active.max_total !== undefined) {
          const remaining =
            active.max_total -
            cart.snapshot.total +
            line.quantity * line.unit_price;
          constraints.max_total = Math.min(
            constraints.max_total ?? Infinity,
            Math.floor(remaining / line.quantity),
          );
        }
      }
    }
    const route = routing?.route;
    const restaurantNameWords = options.restaurant_name
      ? searchWords(options.restaurant_name)
      : [];
    if (options.restaurant_name && !restaurantNameWords.length) {
      return {
        results: searchResultsSchema.parse({ restaurants: [] }),
        retrieval: route ? { route, source: "sql" } : undefined,
      };
    }
    const normalizedCuisine = options.cuisine
      ? searchWords(options.cuisine).join(" ")
      : undefined;
    const selectRows = (limits: typeof constraints) =>
      db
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
            eligibleDishConditions(limits),
            reference ? ne(dishes.id, reference.dish_id) : undefined,
            reference && scope?.milder
              ? lt(dishes.spice_level, reference.spice_level)
              : undefined,
            scope ? eq(restaurants.id, scope.restaurantId) : undefined,
            restaurantNameWords.length
              ? sql`regexp_split_to_array(lower(${restaurants.name}), '[^a-z0-9]+') @> array[${sql.join(
                  restaurantNameWords.map((word) => sql`${word}`),
                  sql`, `,
                )}]::text[]`
              : undefined,
            options.cuisine === undefined
              ? undefined
              : eq(
                  sql`trim(regexp_replace(lower(${restaurants.cuisine}), '[^a-z0-9]+', ' ', 'g'))`,
                  normalizedCuisine ?? "",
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
    const eligibleRows = selectRows(constraints);
    async function finish(results: ReturnType<typeof rankSearchResults>) {
      if (
        !results.restaurants.length &&
        !reference &&
        (max_total !== undefined || max_eta_minutes !== undefined) &&
        (!options.query || !route || route === "exact" || options.preference)
      ) {
        const diagnostics = await selectRows({
          ...constraints,
          max_total: undefined,
          max_eta_minutes: undefined,
        });
        const changes = requiredChanges(
          candidateSchema.array().parse(diagnostics),
          {
            query: options.query,
            restaurant_name: options.restaurant_name,
            max_total,
            max_eta_minutes,
          },
        );
        if (changes)
          return searchResultsSchema.parse({
            ...results,
            required_changes: changes,
          });
      }
      return searchResultsSchema.parse(results);
    }
    if (reference) {
      const rows = candidateSchema.array().parse(await eligibleRows);
      let nearest: string[] = [];
      if (mode === "hybrid" && rows.length) {
        const vector = sql`(select embedding from twiggy_private.dish_embeddings where dish_id = ${reference.dish_id} and model_version = ${indexVersion})`;
        const distance = sql<
          number | null
        >`${dishEmbeddings.embedding} OPERATOR(extensions.<=>) ${vector}`;
        const matches = await db
          .select({ id: dishEmbeddings.dish_id, distance })
          .from(dishEmbeddings)
          .where(
            and(
              eq(dishEmbeddings.model_version, indexVersion),
              inArray(
                dishEmbeddings.dish_id,
                rows.map((r) => r.dish_id),
              ),
            ),
          )
          .orderBy(asc(distance), asc(dishEmbeddings.dish_id))
          .catch(() => []);
        nearest = matches.filter((m) => m.distance !== null).map((m) => m.id);
      }
      const sorted = rankSubstitutes(rows, reference, options, nearest);
      return {
        results: await finish(groupRankedDishes(sorted, 1)),
        retrieval: {
          route: "reference",
          source: nearest.length ? "stored-vector" : "attributes",
          embedding_calls: 0,
        },
      };
    }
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
        results: await finish(results),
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
        results: await finish({ restaurants: [] }),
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
    return { results: await finish(results), retrieval };
  } finally {
    if (!scope) await close();
  }
}
