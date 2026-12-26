import { and, eq, inArray, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import {
  addToCartArgumentsSchema,
  type AddToCartArguments,
  type CartConstraints,
  type CartSnapshot,
} from "../contracts/cart";
import { cartSnapshotSchema, emptyCart } from "../contracts/gate1";
import {
  requestConstraintsSchema,
  storedOrderingProfileSchema,
  type OrderingProfile,
} from "../contracts/profile";
import { activePreviewsAt } from "./confirmation";
import { openDatabase } from "../db/client";
import {
  cartAddRequests,
  carts,
  dishes,
  orderPreviews,
  profiles,
  restaurants,
} from "../db/schema";
import {
  dishEligibilityChecks,
  dishEtaMinutes,
  OrderingConstraintError,
  resolveOrderingConstraints,
  summarizeCart,
} from "./checks";

export type CartTransaction = Parameters<
  Parameters<ReturnType<typeof openDatabase>["db"]["transaction"]>[0]
>[0];

const warningMessages = {
  cart_empty: "Add an item before previewing your order.",
  confirmation_invalid:
    "That confirmation is invalid. Preview your current cart first.",
  confirmation_used: "That confirmation was already used.",
  confirmation_expired: "That confirmation expired. Request a new preview.",
  confirmation_changed:
    "The order details changed. Review a fresh preview before approving.",
  high_value_checkout_unavailable:
    "Orders above ₹2,000 require a second approval. Checkout for this total is unavailable.",

  restaurant_closed: "This restaurant is closed.",
  dish_unavailable: "An item is no longer available.",
  city_mismatch: "The restaurant is outside your profile city.",
  diet_incompatible: "An item conflicts with your diet restrictions.",
  allergen_excluded: "An item has an excluded catalogue allergen tag.",
  budget_cap: "The cart exceeds the explicit order budget.",
  eta_limit: "The cart exceeds the explicit delivery time limit.",
  budget_approval_required:
    "The cart exceeds your default budget. Approve the higher total to continue.",
  restaurant_switch_required:
    "Adding this dish would replace your current cart. Approve the restaurant switch to continue.",
  idempotency_conflict:
    "This idempotency key was used with different arguments.",
  profile_required: "Set up your ordering profile first.",
  cart_limit: "Cart quantity or total exceeds the supported range.",
} as const;

export class CartError extends Error {
  constructor(readonly code: keyof typeof warningMessages) {
    super(warningMessages[code]);
  }
}

async function cartProfile(tx: CartTransaction, userId: string, lock = false) {
  const query = tx
    .select({ preferences: profiles.preferences })
    .from(profiles)
    .where(eq(profiles.userId, userId));
  const [row] = await (lock ? query.for("share") : query);
  if (!row) throw new CartError("profile_required");
  return storedOrderingProfileSchema.parse(row.preferences);
}

function effectiveConstraints(
  profile: OrderingProfile,
  stored: CartConstraints,
) {
  const saved = resolveOrderingConstraints(profile);
  const order = resolveOrderingConstraints(
    { ...profile, diet: "nonveg" },
    stored,
  );
  const dietOrder = ["jain", "veg", "eggetarian", "nonveg"];
  const diet =
    dietOrder.indexOf(saved.diet) < dietOrder.indexOf(order.diet)
      ? saved.diet
      : order.diet;
  return { ...order, diet };
}

function nextConstraints(
  old: CartConstraints,
  change: AddToCartArguments["constraints"],
) {
  return requestConstraintsSchema.parse({
    ...old,
    ...change,
    max_total:
      change?.max_total === null
        ? undefined
        : (change?.max_total ?? old.max_total),
    max_eta_minutes:
      change?.max_eta_minutes === null
        ? undefined
        : (change?.max_eta_minutes ?? old.max_eta_minutes),
    exclude_allergens: change?.exclude_allergens
      ? [
          ...new Set([
            ...(old.exclude_allergens ?? []),
            ...change.exclude_allergens,
          ]),
        ]
      : old.exclude_allergens,
  });
}

async function catalogueLines(
  tx: CartTransaction,
  ids: string[],
  constraints: ReturnType<typeof resolveOrderingConstraints>,
  lock: boolean,
) {
  const checks = dishEligibilityChecks(constraints);
  const query = tx
    .select({
      id: dishes.id,
      name: dishes.name,
      price: dishes.price,
      restaurant: { id: restaurants.id, name: restaurants.name },
      eta_minutes: dishEtaMinutes(constraints.destination),
      cityMatches: sql<boolean>`${checks.city_mismatch}`,
      isOpen: restaurants.is_open,
      dietMatches: sql<boolean>`${checks.diet_incompatible}`,
      allergensMatch: sql<boolean>`${checks.allergen_excluded ?? sql`true`}`,
    })
    .from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurant_id))
    .where(inArray(dishes.id, ids));
  return lock ? query.for("share") : query;
}

function evaluateCart(
  snapshot: CartSnapshot,
  lines: Awaited<ReturnType<typeof catalogueLines>>,
  constraints: ReturnType<typeof resolveOrderingConstraints>,
  approvedTotal: number | null,
): CartSnapshot {
  const warnings = new Set<keyof typeof warningMessages>();
  const byId = new Map(lines.map((line) => [line.id, line]));
  const quote: { price: number; quantity: number; eta_minutes: number }[] = [];
  const items = snapshot.items.map((item) => {
    const line = byId.get(item.dish_id);
    if (!line || line.restaurant.id !== snapshot.restaurant?.id) {
      warnings.add("dish_unavailable");
      return item;
    }
    if (!line.isOpen) warnings.add("restaurant_closed");
    if (!line.cityMatches) warnings.add("city_mismatch");
    if (!line.dietMatches) warnings.add("diet_incompatible");
    if (!line.allergensMatch) warnings.add("allergen_excluded");
    quote.push({
      price: line.price,
      quantity: item.quantity,
      eta_minutes: line.eta_minutes,
    });
    return { ...item, name: line.name, unit_price: line.price };
  });
  // Keep unavailable items visible. Their last known prices are not a valid quote.
  if (warnings.has("dish_unavailable")) {
    return cartSnapshotSchema.parse({
      ...snapshot,
      items,
      eta_minutes: null,
      warnings: [...warnings].map((code) => ({
        code,
        message: warningMessages[code],
      })),
      can_checkout: false,
    });
  }
  const total = quote.reduce(
    (sum, line) => sum + line.price * line.quantity,
    0,
  );
  if (!Number.isSafeInteger(total)) throw new CartError("cart_limit");
  const summary = summarizeCart(quote, constraints);
  for (const blocker of summary.blockers) warnings.add(blocker);
  if (
    summary.budget_approval_required &&
    summary.total > (approvedTotal ?? 0)
  ) {
    warnings.add("budget_approval_required");
  }
  return cartSnapshotSchema.parse({
    ...snapshot,
    items,
    total: summary.total,
    eta_minutes: summary.eta_minutes,
    warnings: [...warnings].map((code) => ({
      code,
      message: warningMessages[code],
    })),
    can_checkout: warnings.size === 0 && items.length > 0,
  });
}

function requireCheckoutReady(cart: CartSnapshot) {
  const blocker = cart.warnings[0];
  if (blocker)
    throw new CartError(blocker.code as keyof typeof warningMessages);
  if (!cart.can_checkout) throw new CartError("cart_empty");
}

export async function lockCartRow(tx: CartTransaction, userId: string) {
  const [row] = await tx
    .select()
    .from(carts)
    .where(eq(carts.userId, userId))
    .for("update");
  return row;
}

export async function recheckCartForCheckout(
  tx: CartTransaction,
  userId: string,
  row: Awaited<ReturnType<typeof lockCartRow>>,
) {
  const snapshot = cartSnapshotSchema.parse(row?.snapshot ?? emptyCart);
  if (!row || !snapshot.items.length) throw new CartError("cart_empty");
  const profile = await cartProfile(tx, userId, true);
  const constraints = effectiveConstraints(profile, row.constraints);
  const lines = await catalogueLines(
    tx,
    snapshot.items.map((item) => item.dish_id),
    constraints,
    true,
  );
  const cart = evaluateCart(snapshot, lines, constraints, row.approvedTotal);
  requireCheckoutReady(cart);
  return { cart, profile };
}

export async function revokeActivePreviews(
  tx: CartTransaction,
  userId: string,
  editedAt: Date,
) {
  await tx
    .update(orderPreviews)
    .set({ revokedAt: editedAt })
    .where(activePreviewsAt(userId, editedAt));
}

export async function readCart(userId: string) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    return await db.transaction(
      async (tx) => {
        const [row] = await tx
          .select()
          .from(carts)
          .where(eq(carts.userId, userId));
        const snapshot = cartSnapshotSchema.parse(row?.snapshot ?? emptyCart);
        if (!row || !snapshot.items.length) return snapshot;
        const profile = await cartProfile(tx, userId);
        const constraints = effectiveConstraints(profile, row.constraints);
        const lines = await catalogueLines(
          tx,
          snapshot.items.map((item) => item.dish_id),
          constraints,
          false,
        );
        return evaluateCart(snapshot, lines, constraints, row.approvedTotal);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  } finally {
    await close();
  }
}

export async function addToCart(userId: string, input: AddToCartArguments) {
  const args = addToCartArgumentsSchema.parse(input);
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    return await db.transaction(async (tx) => {
      // The row lock serializes both first adds and edits for the same owner.
      await tx
        .insert(carts)
        .values({ userId, snapshot: emptyCart })
        .onConflictDoNothing();
      const [row] = await tx
        .select()
        .from(carts)
        .where(eq(carts.userId, userId))
        .for("update");
      const key = args.idempotency_key;
      if (key) {
        const [previous] = await tx
          .select()
          .from(cartAddRequests)
          .where(
            and(
              eq(cartAddRequests.userId, userId),
              eq(cartAddRequests.key, key),
            ),
          );
        if (previous) {
          if (!isDeepStrictEqual(previous.args, args))
            throw new CartError("idempotency_conflict");
          return cartSnapshotSchema.parse(previous.result);
        }
      }

      const snapshot = cartSnapshotSchema.parse(row.snapshot);
      const profile = await cartProfile(tx, userId, true);
      resolveOrderingConstraints(profile, { diet: args.constraints?.diet });
      const stored = nextConstraints(row.constraints, args.constraints);
      const constraints = effectiveConstraints(profile, stored);
      const lines = await catalogueLines(
        tx,
        [
          ...new Set([
            ...snapshot.items.map((item) => item.dish_id),
            args.dish_id,
          ]),
        ],
        constraints,
        true,
      );
      const added = lines.find((line) => line.id === args.dish_id);
      if (!added) throw new CartError("dish_unavailable");

      const switching =
        snapshot.restaurant !== null &&
        snapshot.restaurant.id !== added.restaurant.id;
      if (switching && !args.allow_restaurant_switch)
        throw new CartError("restaurant_switch_required");
      const items = switching ? [] : [...snapshot.items];
      const existing = items.findIndex((item) => item.dish_id === added.id);
      const quantity = (items[existing]?.quantity ?? 0) + args.quantity;
      if (!Number.isSafeInteger(quantity)) throw new CartError("cart_limit");
      const updated = {
        dish_id: added.id,
        name: added.name,
        quantity,
        unit_price: added.price,
      };
      if (existing === -1) items.push(updated);
      else items[existing] = updated;

      let approvedTotal = switching ? null : row.approvedTotal;
      const cart = evaluateCart(
        {
          ...snapshot,
          restaurant: added.restaurant,
          items,
          revision: snapshot.revision + 1,
        },
        lines,
        constraints,
        args.allow_budget_overrun ? Number.MAX_SAFE_INTEGER : approvedTotal,
      );
      requireCheckoutReady(cart);
      if (args.allow_budget_overrun && cart.total > constraints.budget)
        approvedTotal = cart.total;

      await tx
        .update(carts)
        .set({ snapshot: cart, constraints: stored, approvedTotal })
        .where(eq(carts.userId, userId));
      await revokeActivePreviews(tx, userId, new Date());
      if (key)
        await tx
          .insert(cartAddRequests)
          .values({ userId, key, args, result: cart });
      return cart;
    });
  } finally {
    await close();
  }
}

export function cartErrorDetails(error: unknown, fallback: string) {
  if (error instanceof CartError)
    return { code: error.code, message: error.message };
  if (error instanceof OrderingConstraintError) {
    return { code: "invalid_constraints", message: error.message };
  }
  return { code: "cart_unavailable", message: fallback };
}
