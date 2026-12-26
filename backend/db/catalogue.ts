import { readFileSync } from "node:fs";
import { z } from "zod";

const restaurantId = z.string().regex(/^R[0-9]{3}$/);
const dishId = z.string().regex(/^D[0-9]{4}$/);
const rating = z.number().min(0).max(5);

const restaurant = z.strictObject({
  id: restaurantId,
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating,
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.int().min(1).max(4),
});

const dish = z.strictObject({
  id: dishId,
  restaurant_id: restaurantId,
  name: z.string().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.int().min(0).max(5),
  allergens: z.array(
    z.enum([
      "dairy",
      "egg",
      "gluten",
      "peanut",
      "shellfish",
      "soy",
      "tree_nut",
    ]),
  ),
  price: z.int().nonnegative(),
  prep_minutes: z.int().positive(),
  rating,
});

function verifyIds(
  rows: { id: string }[],
  count: number,
  prefix: string,
  width: number,
) {
  const ids = new Set(rows.map(({ id }) => id));
  if (rows.length !== count || ids.size !== count) {
    throw new Error(`Expected ${count} unique ${prefix} IDs`);
  }
  for (let number = 1; number <= count; number++) {
    if (!ids.has(prefix + String(number).padStart(width, "0"))) {
      throw new Error(`Missing original ${prefix} IDs`);
    }
  }
  return ids;
}

export function parseCatalogue(restaurantData: unknown, dishData: unknown) {
  const restaurants = z.array(restaurant).parse(restaurantData);
  const dishes = z.array(dish).parse(dishData);
  const restaurantIds = verifyIds(restaurants, 120, "R", 3);
  verifyIds(dishes, 3000, "D", 4);
  if (dishes.some((row) => !restaurantIds.has(row.restaurant_id))) {
    throw new Error("Invalid dish restaurant link");
  }
  if (dishes.filter((row) => row.spice_level === 0).length !== 430) {
    throw new Error("Expected 430 original zero-spice dishes");
  }
  return { restaurants, dishes };
}

export function loadCatalogue() {
  return parseCatalogue(
    JSON.parse(readFileSync("data/restaurants.json", "utf8")),
    JSON.parse(readFileSync("data/dishes.json", "utf8")),
  );
}
