import { and, eq, inArray, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import {
  addToCartArgumentsSchema,
  updateCartArgumentsSchema,
  type AddToCartArguments,
  type CartConstraints,
  type CartSnapshot,
  type UpdateCartArguments,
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
  cartMutationRequests,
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
  order_not_found: "Order not found.",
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
  cart_item_missing: "That dish is not in your cart.",
  restaurant_switch_multiple_items:
    "A swap cannot move other items to a different restaurant. Remove those items before switching.",
  city_mismatch: "The restaurant is outside your profile city.",
  diet_incompatible: "An item conflicts with your diet restrictions.",
  allergen_excluded: "An item has an excluded catalogue allergen tag.",
  budget_cap: "The cart exceeds the explicit order budget.",
  eta_limit: "The cart exceeds the explicit delivery time limit.",
  budget_approval_required:
    "The cart exceeds your default budget. Approve the higher total to continue.",
  restaurant_switch_required:
    "This change would switch restaurants. Approve the restaurant switch to continue.",
  idempotency_conflict:
    "This idempotency key was used with different arguments.",
  profile_required: "Set up your ordering profile first.",
  cart_limit: "Cart quantity or total exceeds the supported range.",
} as const;

export class CartError extends Error {
  constructor(
    readonly code: keyof typeof warningMessages,
    readonly alternatives?: CartAlternative[],
  ) {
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
  ids: string[] | { restaurantId: string },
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
    .where(
      Array.isArray(ids)
        ? inArray(dishes.id, ids)
        : eq(restaurants.id, ids.restaurantId),
    );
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

type CartRow = NonNullable<Awaited<ReturnType<typeof lockCartRow>>>;

type CartMutation = {
  cart: CartSnapshot;
  constraints: CartConstraints;
  approvedTotal: number | null;
};

async function mutateCart(
  userId: string,
  args: AddToCartArguments | UpdateCartArguments,
  apply: (
    tx: CartTransaction,
    row: CartRow,
    snapshot: CartSnapshot,
  ) => Promise<CartMutation>,
) {
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    return await db.transaction(async (tx) => {
      // The row lock serializes both first adds and edits for the same owner.
      await tx
        .insert(carts)
        .values({ userId, snapshot: emptyCart })
        .onConflictDoNothing();
      const row = await lockCartRow(tx, userId);
      if (!row) throw new Error("Missing locked cart");
      const key = args.idempotency_key;
      if (key) {
        const [previous] = await tx
          .select()
          .from(cartMutationRequests)
          .where(
            and(
              eq(cartMutationRequests.userId, userId),
              eq(cartMutationRequests.key, key),
            ),
          );
        if (previous) {
          if (!isDeepStrictEqual(previous.args, args))
            throw new CartError("idempotency_conflict");
          return cartSnapshotSchema.parse(previous.result);
        }
      }

      const { cart, constraints, approvedTotal } = await apply(
        tx,
        row,
        cartSnapshotSchema.parse(row.snapshot),
      );
      await tx
        .update(carts)
        .set({ snapshot: cart, constraints, approvedTotal })
        .where(eq(carts.userId, userId));
      await revokeActivePreviews(tx, userId, new Date());
      if (key)
        await tx
          .insert(cartMutationRequests)
          .values({ userId, key, args, result: cart });
      return cart;
    });
  } finally {
    await close();
  }
}

export async function addToCart(userId: string, input: AddToCartArguments) {
  const args = addToCartArgumentsSchema.parse(input);
  return mutateCart(userId, args, async (tx, row, snapshot) => {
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

    return { cart, constraints: stored, approvedTotal };
  });
}

function clearedCart(revision: number): CartMutation {
  return {
    cart: { ...emptyCart, revision },
    constraints: {},
    approvedTotal: null,
  };
}

type CartAlternative = {
  edit: UpdateCartArguments;
  total: number;
  eta_minutes: number | null;
};

async function editAlternatives(
  tx: CartTransaction,
  snapshot: CartSnapshot,
  index: number,
  args: Extract<UpdateCartArguments, { action: "swap" | "set_quantity" }>,
  constraints: ReturnType<typeof resolveOrderingConstraints>,
  approvedTotal: number | null,
): Promise<CartAlternative[]> {
  if (!snapshot.restaurant) return [];
  const lines = await catalogueLines(
    tx,
    { restaurantId: snapshot.restaurant.id },
    constraints,
    false,
  );
  const source = snapshot.items[index];
  const candidates =
    args.action === "set_quantity"
      ? lines.filter(
          (line) =>
            line.id === source.dish_id && source.quantity < args.quantity,
        )
      : lines.filter(
          (line) =>
            line.id !== source.dish_id && line.id !== args.replacement_dish_id,
        );
  const alternatives: CartAlternative[] = [];
  for (const candidate of candidates.sort(
    (a, b) => a.price - b.price || a.id.localeCompare(b.id),
  )) {
    const items = [...snapshot.items];
    const existing = items.findIndex(
      (item, position) => position !== index && item.dish_id === candidate.id,
    );
    const quantity = source.quantity + (items[existing]?.quantity ?? 0);
    if (
      !Number.isSafeInteger(quantity) ||
      !Number.isSafeInteger(quantity * candidate.price)
    )
      continue;
    items[index] = {
      dish_id: candidate.id,
      quantity,
      name: candidate.name,
      unit_price: candidate.price,
    };
    if (existing !== -1) items.splice(existing, 1);
    const estimatedTotal = items.reduce(
      (sum, item) =>
        sum +
        (lines.find((line) => line.id === item.dish_id)?.price ??
          item.unit_price) *
          item.quantity,
      0,
    );
    if (!Number.isSafeInteger(estimatedTotal)) continue;
    const cart = evaluateCart(
      { ...snapshot, items },
      lines,
      constraints,
      approvedTotal,
    );
    if (!cart.can_checkout) continue;
    alternatives.push({
      edit:
        args.action === "swap"
          ? {
              action: "swap",
              dish_id: source.dish_id,
              replacement_dish_id: candidate.id,
            }
          : { action: "set_quantity", dish_id: source.dish_id, quantity },
      total: cart.total,
      eta_minutes: cart.eta_minutes,
    });
    if (alternatives.length === 3) break;
  }
  return alternatives;
}

export async function updateCart(userId: string, input: unknown) {
  const args = updateCartArgumentsSchema.parse(input);
  return mutateCart(userId, args, async (tx, row, snapshot) => {
    const revision = snapshot.revision + 1;
    if (args.action === "clear") return clearedCart(revision);

    const index = snapshot.items.findIndex(
      (item) => item.dish_id === args.dish_id,
    );
    const source = snapshot.items[index];
    if (!source) throw new CartError("cart_item_missing");
    const items = [...snapshot.items];
    let restaurant = snapshot.restaurant;
    let approvedTotal = row.approvedTotal;

    if (args.action === "remove") {
      items.splice(index, 1);
      if (!items.length) return clearedCart(revision);
    } else if (args.action === "set_quantity") {
      items[index] = { ...source, quantity: args.quantity };
    }

    const profile = await cartProfile(tx, userId, true);
    const constraints = effectiveConstraints(profile, row.constraints);
    const ids = items.map((item) => item.dish_id);
    if (args.action === "swap") ids.push(args.replacement_dish_id);
    const lines = await catalogueLines(
      tx,
      [...new Set(ids)],
      constraints,
      true,
    );

    try {
      if (args.action === "swap") {
        const replacement = lines.find(
          (line) => line.id === args.replacement_dish_id,
        );
        if (!replacement) throw new CartError("dish_unavailable");
        if (restaurant?.id !== replacement.restaurant.id) {
          if (!args.allow_restaurant_switch)
            throw new CartError("restaurant_switch_required");
          if (items.length !== 1)
            throw new CartError("restaurant_switch_multiple_items");
          approvedTotal = null;
        }
        restaurant = replacement.restaurant;
        const existing = items.findIndex(
          (item) => item.dish_id === replacement.id,
        );
        const quantity = source.quantity + (items[existing]?.quantity ?? 0);
        if (!Number.isSafeInteger(quantity)) throw new CartError("cart_limit");
        const line = {
          dish_id: replacement.id,
          quantity,
          name: replacement.name,
          unit_price: replacement.price,
        };
        if (existing === -1) items[index] = line;
        else {
          items[existing] = line;
          items.splice(index, 1);
        }
      }

      const approved = args.action !== "remove" && args.allow_budget_overrun;
      const cart = evaluateCart(
        {
          ...snapshot,
          restaurant,
          items,
          revision,
          total: items.reduce(
            (sum, item) => sum + item.unit_price * item.quantity,
            0,
          ),
        },
        lines,
        constraints,
        approved ? Number.MAX_SAFE_INTEGER : approvedTotal,
      );

      // Removal is also a recovery action. Surface remaining blockers so the
      // caller can remove them without making the cart eligible for checkout.
      if (args.action !== "remove") requireCheckoutReady(cart);
      if (approved && cart.total > constraints.budget)
        approvedTotal = cart.total;
      return { cart, constraints: row.constraints, approvedTotal };
    } catch (error) {
      if (!(error instanceof CartError) || args.action === "remove")
        throw error;
      const alternatives = await editAlternatives(
        tx,
        snapshot,
        index,
        args,
        constraints,
        row.approvedTotal,
      );
      throw new CartError(error.code, alternatives);
    }
  });
}

export function cartErrorDetails(error: unknown, fallback: string) {
  if (error instanceof CartError)
    return {
      code: error.code,
      message: error.message,
      ...(error.alternatives && { alternatives: error.alternatives }),
    };
  if (error instanceof OrderingConstraintError) {
    return { code: "invalid_constraints", message: error.message };
  }
  return { code: "cart_unavailable", message: fallback };
}
