import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import {
  requestConstraintsSchema,
  type OrderingProfile,
} from "../contracts/profile";
import { dishes, restaurants } from "../db/schema";

type Diet = OrderingProfile["diet"];
type Coordinates = { lat: number; lng: number };

const dietOrder: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
const cityCenters: ReadonlyMap<string, Coordinates> = new Map([
  ["bengaluru", { lat: 12.9716, lng: 77.5946 }],
  ["mumbai", { lat: 19.076, lng: 72.8777 }],
  ["delhi", { lat: 28.6139, lng: 77.209 }],
  ["hyderabad", { lat: 17.385, lng: 78.4867 }],
  ["chennai", { lat: 13.0827, lng: 80.2707 }],
  ["pune", { lat: 18.5204, lng: 73.8567 }],
]);

export class OrderingConstraintError extends Error {}

export function resolveOrderingConstraints(
  profile: OrderingProfile,
  request: unknown = {},
) {
  const requested = requestConstraintsSchema.parse(request);
  const diet = requested.diet ?? profile.diet;
  if (dietOrder.indexOf(diet) > dietOrder.indexOf(profile.diet)) {
    throw new OrderingConstraintError(
      "Request diet would weaken the saved diet",
    );
  }
  const city = profile.city.trim().toLowerCase();
  const destination = profile.address ?? cityCenters.get(city);
  if (!destination)
    throw new OrderingConstraintError(
      "No delivery coordinates for profile city",
    );

  return {
    diet,
    allergens: [
      ...new Set([
        ...profile.allergens,
        ...(requested.exclude_allergens ?? []),
      ]),
    ],
    city,
    destination,
    budget: profile.budget,
    max_total: requested.max_total,
    max_eta_minutes: requested.max_eta_minutes,
  };
}

const earthRadiusKm = 6371;
const deliverySpeedKmh = 20;
const travelFactor = (2 * earthRadiusKm * 60) / deliverySpeedKmh;

export function travelMinutes(from: Coordinates, to: Coordinates) {
  const radians = Math.PI / 180;
  const a =
    Math.sin(((from.lat - to.lat) * radians) / 2) ** 2 +
    Math.cos(from.lat * radians) *
      Math.cos(to.lat * radians) *
      Math.sin(((from.lng - to.lng) * radians) / 2) ** 2;
  return travelFactor * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))));
}

export function dishEtaMinutes(destination: Coordinates) {
  const a = sql`power(sin(radians(${restaurants.lat} - ${destination.lat}::double precision) / 2), 2)
    + cos(radians(${restaurants.lat})) * cos(radians(${destination.lat}::double precision))
    * power(sin(radians(${restaurants.lng} - ${destination.lng}::double precision) / 2), 2)`;
  return sql<number>`ceil(${dishes.prep_minutes} + ${travelFactor}::double precision
    * asin(sqrt(least(1, greatest(0, ${a})))) )::integer`;
}

const allowedTypes: Record<Diet, string[]> = {
  jain: ["veg"],
  veg: ["veg"],
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};

export function dishEligibilityChecks(
  constraints: ReturnType<typeof resolveOrderingConstraints>,
) {
  const exclusions = constraints.allergens;
  return {
    city_mismatch: eq(sql`lower(${restaurants.city})`, constraints.city),
    restaurant_closed: eq(restaurants.is_open, true),
    diet_incompatible: and(
      inArray(dishes.veg_type, allowedTypes[constraints.diet]),
      constraints.diet === "jain" ? eq(dishes.jain_friendly, true) : undefined,
    ),
    allergen_excluded:
      exclusions.length > 0
        ? sql`not (${dishes.allergens} && array[${sql.join(
            exclusions.map((tag) => sql`${tag}`),
            sql`, `,
          )}]::text[])`
        : undefined,
    budget_cap:
      constraints.max_total === undefined
        ? undefined
        : lte(dishes.price, sql`${constraints.max_total}::double precision`),
    eta_limit:
      constraints.max_eta_minutes === undefined
        ? undefined
        : lte(
            dishEtaMinutes(constraints.destination),
            sql`${constraints.max_eta_minutes}::double precision`,
          ),
  };
}

export function eligibleDishConditions(
  constraints: ReturnType<typeof resolveOrderingConstraints>,
) {
  return and(...Object.values(dishEligibilityChecks(constraints)));
}

const quoteLine = z.object({
  price: z.int().nonnegative(),
  quantity: z.int().positive(),
  eta_minutes: z.int().nonnegative(),
});

type QuoteLimits = {
  budget: number;
  max_total?: number;
  max_eta_minutes?: number;
};

// Lines use catalogue prices and SQL ETAs for dishes at the same restaurant.
export function summarizeCart(
  lines: readonly z.input<typeof quoteLine>[],
  limits: QuoteLimits,
) {
  let total = 0;
  let eta_minutes: number | null = null;
  for (const raw of lines) {
    const line = quoteLine.parse(raw);
    total += line.price * line.quantity;
    if (!Number.isSafeInteger(total))
      throw new Error("Cart total exceeds supported range");
    eta_minutes = Math.max(eta_minutes ?? 0, line.eta_minutes);
  }

  const blockers: ("budget_cap" | "eta_limit")[] = [];
  if (limits.max_total !== undefined && total > limits.max_total)
    blockers.push("budget_cap");
  if (
    eta_minutes !== null &&
    limits.max_eta_minutes !== undefined &&
    eta_minutes > limits.max_eta_minutes
  ) {
    blockers.push("eta_limit");
  }
  return {
    total,
    eta_minutes,
    blockers,
    budget_approval_required: total > limits.budget,
  };
}
