import { asc, eq, sql } from "drizzle-orm";
import {
  exclusionReasonSchema,
  menuArgumentsSchema,
  menuResultsSchema,
} from "../contracts/menu";
import { openDatabase } from "../db/client";
import { dishes, restaurants } from "../db/schema";
import {
  dishEligibilityChecks,
  dishEtaMinutes,
  OrderingConstraintError,
  resolveOrderingConstraints,
} from "./checks";
import { readOrderingProfile } from "./profile";
import { searchRestaurants } from "./search";

export async function getMenu(userId: string, input: unknown) {
  const { restaurant_id, reference_dish_id, milder, ...filters } =
    menuArgumentsSchema.parse(input);
  if (milder !== undefined && !reference_dish_id)
    throw new OrderingConstraintError(
      "A reference dish is required for relative heat.",
    );
  const targeted =
    reference_dish_id ||
    Object.values(filters).some((value) => value !== undefined);
  const connection = openDatabase(process.env.DATABASE_URL);
  const { db, close } = connection;
  try {
    const [restaurant] = await db
      .select({
        id: restaurants.id,
        name: restaurants.name,
        city: restaurants.city,
        cuisine: restaurants.cuisine,
        rating: restaurants.rating,
        is_open: restaurants.is_open,
      })
      .from(restaurants)
      .where(eq(restaurants.id, restaurant_id));
    if (!restaurant) throw new OrderingConstraintError("Restaurant not found.");

    if (targeted) {
      const { results, retrieval } = await searchRestaurants(userId, filters, {
        restaurantId: restaurant.id,
        referenceId: reference_dish_id,
        milder,
        connection,
      });
      const matches = results.restaurants[0]?.dishes ?? [];
      return {
        menu: menuResultsSchema.parse({
          mode: "targeted",
          ...(results.required_changes
            ? { required_changes: results.required_changes }
            : {}),
          restaurant,
          dishes: matches.map((dish) => ({
            ...dish,
            eligible: true,
            exclusion_reasons: [],
          })),
        }),
        retrieval,
      };
    }

    const profile = await readOrderingProfile(userId, connection);
    if (!profile)
      throw new OrderingConstraintError(
        "Save an ordering profile before browsing a menu.",
      );
    const constraints = resolveOrderingConstraints(profile);
    const checks = dishEligibilityChecks(constraints);
    const eligibility = Object.fromEntries(
      exclusionReasonSchema.options.map((reason) => [
        reason,
        sql<boolean>`${checks[reason] ?? sql`true`}`,
      ]),
    );
    const rows = await db
      .select({
        id: dishes.id,
        restaurant_id: dishes.restaurant_id,
        name: dishes.name,
        price: dishes.price,
        eta_minutes: dishEtaMinutes(constraints.destination),
        spice_level: dishes.spice_level,
        veg_type: dishes.veg_type,
        jain_friendly: dishes.jain_friendly,
        allergens: dishes.allergens,
        eligibility,
      })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurant_id, restaurants.id))
      .where(eq(restaurants.id, restaurant_id))
      .orderBy(asc(dishes.id));
    return {
      menu: menuResultsSchema.parse({
        mode: "browse",
        restaurant,
        dishes: rows.map(({ eligibility, ...dish }) => {
          const reasons = exclusionReasonSchema.options.filter(
            (reason) => eligibility[reason] !== true,
          );
          return {
            ...dish,
            eligible: !reasons.length,
            exclusion_reasons: reasons,
          };
        }),
      }),
      retrieval: undefined,
    };
  } finally {
    await close();
  }
}
