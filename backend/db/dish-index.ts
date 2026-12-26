import { createHash } from "node:crypto";
import { embeddingModel } from "../contracts/embedding";
import type { loadCatalogue } from "./catalogue";

export const indexVersion = [
  embeddingModel.id,
  embeddingModel.revision,
  "sentence-transformers-5.7.0-cpu",
  "dish-v1",
].join(":");

export function prepareDishes(source: ReturnType<typeof loadCatalogue>) {
  const cuisines = new Map(
    source.restaurants.map((row) => [row.id, row.cuisine]),
  );
  return source.dishes.map((dish) => {
    const cuisine = cuisines.get(dish.restaurant_id);
    if (!cuisine) throw new Error("Missing restaurant cuisine");
    const text = [
      dish.name,
      cuisine,
      dish.veg_type,
      dish.jain_friendly ? "Jain friendly" : "",
      `spice level ${dish.spice_level} of 5`,
    ]
      .filter(Boolean)
      .join(". ");
    return {
      dish_id: dish.id,
      text,
      input_hash: createHash("sha256").update(text).digest("hex"),
    };
  });
}

export function planIndex(
  rows: ReturnType<typeof prepareDishes>,
  stored: { dish_id: string; model_version: string; input_hash: string }[],
  version: string,
) {
  const hashes = new Map(
    stored
      .filter((row) => row.model_version === version)
      .map((row) => [row.dish_id, row.input_hash]),
  );
  return rows.filter((row) => hashes.get(row.dish_id) !== row.input_hash);
}
