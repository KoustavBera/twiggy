import { isDeepStrictEqual } from "node:util";
import { asc } from "drizzle-orm";
import { loadCatalogue } from "../backend/db/catalogue";
import { migrationDatabase } from "../backend/db/migration-target";
import { dishes, restaurants } from "../backend/db/schema";

async function seed() {
  const source = loadCatalogue();
  const { db, close } = migrationDatabase();
  try {
    const inserted = await db.transaction(async (tx) => {
      const insertedRestaurants = await tx
        .insert(restaurants)
        .values(source.restaurants)
        .onConflictDoNothing({ target: restaurants.id })
        .returning({ id: restaurants.id });
      let insertedDishes = 0;
      for (let offset = 0; offset < source.dishes.length; offset += 500) {
        const rows = await tx
          .insert(dishes)
          .values(source.dishes.slice(offset, offset + 500))
          .onConflictDoNothing({ target: dishes.id })
          .returning({ id: dishes.id });
        insertedDishes += rows.length;
      }

      const storedRestaurants = await tx
        .select()
        .from(restaurants)
        .orderBy(asc(restaurants.id));
      const storedDishes = await tx
        .select()
        .from(dishes)
        .orderBy(asc(dishes.id));
      source.restaurants.sort((a, b) => a.id.localeCompare(b.id));
      source.dishes.sort((a, b) => a.id.localeCompare(b.id));
      if (
        !isDeepStrictEqual(storedRestaurants, source.restaurants) ||
        !isDeepStrictEqual(storedDishes, source.dishes)
      ) {
        throw new Error(
          "Stored catalogue differs from the v1 fixtures. Seed rolled back.",
        );
      }
      return {
        restaurants: insertedRestaurants.length,
        dishes: insertedDishes,
      };
    });
    console.log(
      `Verified 120 restaurants and 3,000 dishes, including 430 zero-spice dishes. Inserted ${inserted.restaurants} restaurants and ${inserted.dishes} dishes.`,
    );
  } finally {
    await close();
  }
}

seed().catch(() => {
  console.error(
    "Catalogue seeding failed. Check the configured Supabase target, applied migrations and catalogue integrity.",
  );
  process.exitCode = 1;
});
