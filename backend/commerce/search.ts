import { and, eq, gte, lte, sql } from "drizzle-orm";
import { z } from "zod";
import {
  dishMatchSchema,
  searchArgumentsSchema,
  searchResultsSchema,
} from "../contracts/search";
import { openDatabase } from "../db/client";
import { dishes, restaurants } from "../db/schema";
import {
  dishEtaMinutes,
  eligibleDishConditions,
  OrderingConstraintError,
  resolveOrderingConstraints,
} from "./checks";
import { readOrderingProfile } from "./profile";
import { rankSearchResults } from "./search-ranking";
import { routeSearchQuery } from "./search-routing";

const candidateSchema = dishMatchSchema.omit({ id: true, name: true }).extend({
  dish_id: z.string(),
  dish_name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  restaurant_rating: z.number().min(0).max(5),
  cuisine: z.string(),
  city: z.string(),
});

export async function searchRestaurants(userId: string, input: unknown) {
  const mode = process.env.RETRIEVAL_MODE ?? "sql";
  if (mode !== "sql" && mode !== "hybrid") {
    throw new Error("Unsupported restaurant retrieval mode");
  }
  const { diet, exclude_allergens, max_total, max_eta_minutes, ...options } =
    searchArgumentsSchema.parse(input);
  const routing =
    mode === "hybrid" ? routeSearchQuery(options.query) : undefined;
  const profile = await readOrderingProfile(userId);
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
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    const rows = await db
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
          options.cuisine === undefined
            ? undefined
            : eq(
                sql`lower(${restaurants.cuisine})`,
                options.cuisine.toLowerCase(),
              ),
          options.min_rating === undefined
            ? undefined
            : gte(restaurants.rating, options.min_rating),
          options.max_spice === undefined
            ? undefined
            : lte(dishes.spice_level, options.max_spice),
        ),
      );
    const results = searchResultsSchema.parse(
      rankSearchResults(candidateSchema.array().parse(rows), options),
    );
    return { results, routing };
  } finally {
    await close();
  }
}
