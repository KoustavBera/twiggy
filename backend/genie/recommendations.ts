import type { z } from "zod";
import type { dishMatchSchema, changesSchema } from "../contracts/search";

export function describeDish(
  dish: Pick<
    z.output<typeof dishMatchSchema>,
    "price" | "eta_minutes" | "spice_level" | "allergens" | "veg_type"
  >,
) {
  const tags = dish.allergens.length
    ? "listed allergens: " + dish.allergens.join(", ")
    : "no listed allergen tags";
  return [
    "₹" + dish.price,
    dish.eta_minutes + " min",
    "heat " + dish.spice_level + "/5",
    dish.veg_type,
    tags,
  ].join(" · ");
}

export function noMatch(changes?: z.output<typeof changesSchema>) {
  const lead = "I couldn't find an eligible match with those filters.";
  if (!changes) return lead + " Would you like to try a different dish?";
  const limits = [];
  if (changes.max_total !== undefined)
    limits.push("₹" + changes.max_total + " per serving");
  if (changes.max_eta_minutes !== undefined)
    limits.push(changes.max_eta_minutes + " min for delivery");
  return (
    lead +
    " One possible search would require " +
    limits.join(" and ") +
    ". Nothing has changed. " +
    (changes.max_total !== undefined
      ? "Is your budget flexible?"
      : "Is the delivery time flexible?")
  );
}
