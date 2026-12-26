import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { and, eq } from "drizzle-orm";
import { parseGate1BackendEnv } from "../backend/config/env";
import {
  cartSnapshotSchema,
  emptyCart,
  evalTokenResponseSchema,
} from "../backend/contracts/gate1";
import { orderPreviewSchema } from "../backend/contracts/preview";
import { menuResultsSchema } from "../backend/contracts/menu";
import { loadCatalogue } from "../backend/db/catalogue";
import { migrationDatabase } from "../backend/db/migration-target";
import { carts, orderPreviews, profiles } from "../backend/db/schema";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:3102");
assert.ok(origin.protocol === "http:" && origin.hostname === "127.0.0.1");
let step = "setup";

async function run() {
  const env = parseGate1BackendEnv(parseEnv(readFileSync(".env", "utf8")));
  const { auth } = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY,
    {
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );
  const users: string[] = [];
  const { db, close } = migrationDatabase();
  const profile = {
    city: "Bengaluru",
    diet: "veg" as const,
    allergens: ["peanut" as const],
    budget: 2000,
  };
  let id = 0;
  const request = (path: string, body?: object, token?: string) =>
    fetch(new URL(path, origin), {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  async function provision() {
    const res = await request("/api/eval/token", profile);
    assert.equal(res.status, 200);
    const { token } = evalTokenResponseSchema.parse(await res.json());
    const { data } = await auth.getUser(token);
    assert.ok(data.user?.app_metadata.twiggy_eval);
    users.push(data.user.id);
    return { token, userId: data.user.id };
  }
  async function rpc(token: string, method: string, params?: object) {
    const requestId = ++id;
    const start = performance.now();
    const res = await request(
      "/mcp",
      { jsonrpc: "2.0", id: requestId, method, params },
      token,
    );
    assert.equal(res.status, 200);
    const raw = await res.text();
    const reply = JSON.parse(raw);
    assert.equal(reply.id, requestId);
    if (method === "tools/call") {
      console.log(
        `${step}: ${Math.round(performance.now() - start)} ms, ${Buffer.byteLength(raw)} bytes`,
      );
    }
    return reply;
  }
  const call = (token: string, name: string, args: object) =>
    rpc(token, "tools/call", { name, arguments: args });
  async function success(token: string, name: string, args: object) {
    const reply = await call(token, name, args);
    assert.ok(
      !reply.error && !reply.result?.isError && reply.result?.structuredContent,
      reply.result?.content?.[0]?.text ?? "No successful tool result",
    );
    return reply.result.structuredContent;
  }
  async function rejected(token: string, args: object, code?: string) {
    const reply = await call(token, "add_to_cart", args);
    assert.ok(reply.error || reply.result?.isError);
    if (code)
      assert.equal(reply.result?._meta?.["twiggy/cart_error"]?.code, code);
  }
  const view = async (token: string) =>
    cartSnapshotSchema.parse(await success(token, "view_cart", {}));
  const add = async (token: string, args: object) =>
    cartSnapshotSchema.parse(await success(token, "add_to_cart", args));

  try {
    step = "authentication and tool discovery";
    assert.equal(
      (await request("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }))
        .status,
      401,
    );
    const first = await provision();
    const second = await provision();
    const { token, userId } = first;
    assert.equal(
      (
        await rpc(token, "initialize", {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "twiggy-cart-smoke", version: "1" },
        })
      ).result?.serverInfo.name,
      "twiggy",
    );
    assert.equal(
      (
        await request(
          "/mcp",
          { jsonrpc: "2.0", method: "notifications/initialized" },
          token,
        )
      ).status,
      202,
    );
    const { result } = await rpc(token, "tools/list");
    const toolSchema = (name: string) =>
      result.tools.find((tool: { name: string }) => tool.name === name);
    assert.ok(toolSchema("add_to_cart")?.inputSchema);
    assert.deepEqual(
      toolSchema("add_to_cart").outputSchema,
      toolSchema("view_cart").outputSchema,
    );
    assert.deepEqual(await view(token), emptyCart);

    if (process.argv.includes("--update")) {
      const inventory = toolSchema("update_cart");
      assert.deepEqual(inventory.inputSchema.properties.action.enum, [
        "set_quantity",
        "remove",
        "swap",
        "clear",
      ]);
      assert.deepEqual(
        inventory.outputSchema,
        toolSchema("add_to_cart").outputSchema,
      );

      const edit = async (args: object) =>
        cartSnapshotSchema.parse(await success(token, "update_cart", args));
      async function denied(
        args: object,
        code?: string,
        tool = "update_cart",
        bearer = token,
      ) {
        const reply = await call(bearer, tool, args);
        assert.ok(reply.error || reply.result?.isError);
        if (code)
          assert.equal(reply.result?._meta?.["twiggy/cart_error"]?.code, code);
        return reply.result?._meta?.["twiggy/cart_error"];
      }
      const sourceDish = "D0001";
      const replacement = "D0009";
      const baseCap = 1800;

      step = "malformed updates are rejected";
      for (const args of [
        { action: "set_quantity", dish_id: sourceDish },
        { action: "set_quantity", dish_id: sourceDish, quantity: 0 },
        { action: "remove", dish_id: sourceDish, quantity: 1 },
        {
          action: "swap",
          dish_id: sourceDish,
          replacement_dish_id: sourceDish,
        },
        { action: "swap", dish_id: sourceDish },
        { action: "clear", user_id: second.userId },
        { action: "clear", dish_id: sourceDish },
        { action: "update", dish_id: sourceDish },
      ])
        await denied(args);

      step = "original add, concurrent absolute set, and stale preview";
      const initial = await add(token, {
        dish_id: sourceDish,
        quantity: 1,
        constraints: { max_total: baseCap },
      });
      const preview = orderPreviewSchema.parse(
        await success(token, "preview_order", {}),
      );
      const set = {
        action: "set_quantity",
        dish_id: sourceDish,
        quantity: 2,
        idempotency_key: "set-quantity",
      };
      const [updated, replay] = await Promise.all([edit(set), edit(set)]);
      assert.deepEqual(replay, updated);
      assert.equal(updated.revision, initial.revision + 1);
      assert.equal(updated.items[0].quantity, 2);
      assert.equal(updated.total, initial.total * 2);
      assert.equal(updated.eta_minutes, initial.eta_minutes);
      assert.equal(updated.can_checkout, true);
      await denied({ ...set, quantity: 3 }, "idempotency_conflict");
      await denied(
        {
          dish_id: sourceDish,
          quantity: 1,
          idempotency_key: set.idempotency_key,
        },
        "idempotency_conflict",
        "add_to_cart",
      );
      await denied(
        { confirmation_id: preview.confirmation_id },
        "confirmation_changed",
        "place_order",
      );
      await denied(set, "cart_item_missing", "update_cart", second.token);
      const isolated = await add(second.token, {
        dish_id: sourceDish,
        quantity: 1,
        idempotency_key: set.idempotency_key,
      });
      assert.equal(isolated.items[0].quantity, 1);
      const incremented = await add(token, {
        dish_id: sourceDish,
        quantity: 2,
      });
      assert.equal(incremented.items[0].quantity, 4);
      assert.equal(incremented.total, initial.total * 4);

      step =
        "failed swap leaves the cart unchanged and successful swap merges servings";
      const twoLines = await add(token, { dish_id: replacement, quantity: 1 });
      const swap = {
        action: "swap",
        dish_id: sourceDish,
        replacement_dish_id: replacement,
      };
      const keptPreview = orderPreviewSchema.parse(
        await success(token, "preview_order", {}),
      );
      const blocked = await denied(
        { ...swap, replacement_dish_id: "D0002" },
        "diet_incompatible",
      );
      assert.ok(blocked.alternatives.length > 0);
      assert.ok(
        blocked.alternatives.some(
          (option: { edit: { replacement_dish_id: string } }) =>
            option.edit.replacement_dish_id === replacement,
        ),
      );
      await denied(
        { ...swap, replacement_dish_id: "D4000" },
        "dish_unavailable",
      );
      assert.deepEqual(await view(token), twoLines);

      const catalogue = loadCatalogue();
      const otherIds = new Set(
        catalogue.restaurants
          .filter(
            (restaurant) =>
              restaurant.is_open &&
              restaurant.city === profile.city &&
              restaurant.id !== "R001",
          )
          .map((restaurant) => restaurant.id),
      );
      const elsewhere = catalogue.dishes.find(
        (dish) =>
          otherIds.has(dish.restaurant_id) &&
          dish.veg_type === "veg" &&
          !dish.allergens.includes("peanut") &&
          dish.price < 300,
      );
      assert.ok(elsewhere);
      await denied(
        {
          ...swap,
          replacement_dish_id: elsewhere.id,
          allow_restaurant_switch: true,
        },
        "restaurant_switch_multiple_items",
      );
      assert.deepEqual(await view(token), twoLines);
      const [kept] = await db
        .select({
          revokedAt: orderPreviews.revokedAt,
          consumedAt: orderPreviews.consumedAt,
        })
        .from(orderPreviews)
        .where(
          and(
            eq(orderPreviews.userId, userId),
            eq(orderPreviews.confirmationId, keptPreview.confirmation_id),
          ),
        );
      assert.equal(kept.revokedAt, null);
      assert.equal(kept.consumedAt, null);
      const swapped = await edit(swap);
      assert.equal(swapped.revision, twoLines.revision + 1);
      assert.deepEqual(
        swapped.items.map((item) => [item.dish_id, item.quantity]),
        [[replacement, 5]],
      );
      assert.equal(swapped.total, 5 * twoLines.items[1].unit_price);
      await denied(
        { confirmation_id: keptPreview.confirmation_id },
        "confirmation_changed",
        "place_order",
      );

      step = "caps and explicit permission on edits";
      const move = {
        action: "swap",
        dish_id: replacement,
        replacement_dish_id: elsewhere.id,
      };
      await denied(move, "restaurant_switch_required");
      await denied(
        {
          action: "set_quantity",
          dish_id: replacement,
          quantity: 20,
          allow_budget_overrun: true,
        },
        "budget_cap",
      );
      await db
        .update(profiles)
        .set({ preferences: { ...profile, budget: 1 } })
        .where(eq(profiles.userId, userId));
      await denied(
        { ...move, allow_restaurant_switch: true },
        "budget_approval_required",
      );
      const switched = await edit({
        ...move,
        allow_restaurant_switch: true,
        allow_budget_overrun: true,
      });
      assert.equal(switched.restaurant?.id, elsewhere.restaurant_id);
      assert.equal(switched.items[0].quantity, 5);
      assert.equal(switched.total, elsewhere.price * 5);
      await db
        .update(profiles)
        .set({ preferences: profile })
        .where(eq(profiles.userId, userId));

      step = "remove unavailable items, clear the cart, and reset old caps";
      const lost = ["D4001", "D4002"].map((dish_id) => ({
        dish_id,
        quantity: 1,
        name: "Unavailable fixture",
        unit_price: 10,
      }));
      await db
        .update(carts)
        .set({
          snapshot: {
            ...switched,
            items: [...switched.items, ...lost],
            total: switched.total + 20,
          },
        })
        .where(eq(carts.userId, userId));
      const partial = await edit({
        action: "remove",
        dish_id: lost[0].dish_id,
      });
      assert.equal(partial.can_checkout, false);
      assert.ok(
        partial.warnings.some((warning) => warning.code === "dish_unavailable"),
      );
      assert.equal(partial.total, switched.total + 10);
      assert.equal(partial.revision, switched.revision + 1);
      const repaired = await edit({
        action: "remove",
        dish_id: lost[1].dish_id,
      });
      assert.equal(repaired.can_checkout, true);
      assert.equal(repaired.eta_minutes, switched.eta_minutes);
      assert.equal(repaired.total, switched.total);
      assert.deepEqual(repaired.items, switched.items);
      await db
        .update(carts)
        .set({ constraints: { max_total: repaired.total } })
        .where(eq(carts.userId, userId));
      const clearPreview = orderPreviewSchema.parse(
        await success(token, "preview_order", {}),
      );
      const clear = { action: "clear", idempotency_key: "clear" };
      const cleared = await edit(clear);
      assert.deepEqual(cleared, {
        ...emptyCart,
        revision: repaired.revision + 1,
      });
      assert.deepEqual(await edit(clear), cleared);
      await denied(
        { confirmation_id: clearPreview.confirmation_id },
        "confirmation_changed",
        "place_order",
      );
      const newCart = await add(token, {
        dish_id: sourceDish,
        quantity: 5,
        allow_budget_overrun: true,
      });
      assert.equal(newCart.total, initial.total * 5);
      await edit({ action: "clear" });
      const uncapped = await add(token, {
        dish_id: sourceDish,
        quantity: 1,
        constraints: { max_total: initial.total },
      });
      const removedLast = await edit({ action: "remove", dish_id: sourceDish });
      assert.deepEqual(removedLast, {
        ...emptyCart,
        revision: uncapped.revision + 1,
      });
      assert.equal(
        (await add(token, { dish_id: sourceDish, quantity: 2 })).total,
        initial.total * 2,
      );
      step = "request restrictions survive edits and block unsafe replacements";
      await edit({ action: "clear" });
      await add(token, {
        dish_id: sourceDish,
        quantity: 1,
        constraints: {
          exclude_allergens: ["gluten"],
          max_total: initial.total * 2,
        },
      });
      const restricted = await edit({
        action: "set_quantity",
        dish_id: sourceDish,
        quantity: 2,
      });
      await denied(
        {
          action: "swap",
          dish_id: sourceDish,
          replacement_dish_id: replacement,
        },
        "allergen_excluded",
      );
      assert.deepEqual(await view(token), restricted);
      await edit({ action: "clear" });
      const capped = await add(token, {
        dish_id: replacement,
        quantity: 1,
        constraints: { max_total: twoLines.items[1].unit_price },
      });
      await denied(
        {
          action: "swap",
          dish_id: replacement,
          replacement_dish_id: sourceDish,
          allow_budget_overrun: true,
        },
        "budget_cap",
      );
      assert.deepEqual(await view(token), capped);
      assert.deepEqual(await view(second.token), isolated);
      console.log("Gate 3.1 direct MCP update_cart checks passed.");
      return;
    }

    step = "full menu excluded dish write";
    const menu = menuResultsSchema.parse(
      await success(token, "get_menu", { restaurant_id: "R001" }),
    );
    const selected = menu.dishes.find((dish) => dish.eligible);
    const excluded = menu.dishes.find(
      (dish) =>
        !dish.eligible && dish.exclusion_reasons.includes("diet_incompatible"),
    );
    assert.ok(selected && excluded);
    const args = { dish_id: selected.id, quantity: 1 };
    await rejected(
      token,
      { ...args, dish_id: excluded.id },
      "diet_incompatible",
    );
    await rejected(token, { ...args, quantity: 0 });
    await rejected(token, { ...args, quantity: 1.5 });
    await rejected(token, { ...args, user_id: second.userId });
    await rejected(token, { ...args, unit_price: 1 });
    assert.deepEqual(await view(token), emptyCart);

    const source = loadCatalogue();
    const closed = source.restaurants.find(
      (restaurant) => !restaurant.is_open && restaurant.city === profile.city,
    );
    const closedDish = source.dishes.find(
      (dish) => dish.restaurant_id === closed?.id,
    );
    assert.ok(closed && closedDish);
    step = "closed restaurant cannot accept adds";
    await rejected(
      token,
      { ...args, dish_id: closedDish.id },
      "restaurant_closed",
    );

    step = "add, concurrent idempotency, key mismatch and owner isolation";
    const keyed = {
      ...args,
      idempotency_key: "same-request",
      constraints: { max_total: selected.price * 3 },
    };
    const [initial, replay] = await Promise.all([
      add(token, keyed),
      add(token, keyed),
    ]);
    assert.deepEqual(replay, initial);
    assert.equal(initial.can_checkout, true);
    assert.equal(initial.total, selected.price);
    assert.equal(initial.eta_minutes, selected.eta_minutes);
    await rejected(token, { ...keyed, quantity: 2 }, "idempotency_conflict");
    assert.deepEqual(await view(second.token), emptyCart);
    const isolated = await add(second.token, keyed);
    assert.equal(isolated.revision, 1);
    assert.deepEqual(await view(token), initial);

    step = "distinct concurrent increments, order cap, and Commerce API parity";
    await Promise.all([add(token, args), add(token, args)]);
    const filled = await view(token);
    assert.equal(filled.revision, 3);
    assert.equal(filled.items[0].quantity, 3);
    assert.equal(filled.total, selected.price * 3);
    await rejected(token, args, "budget_cap");
    await rejected(
      token,
      { ...args, constraints: { max_eta_minutes: selected.eta_minutes - 1 } },
      "budget_cap",
    );
    await rejected(
      token,
      {
        ...args,
        constraints: {
          max_total: null,
          max_eta_minutes: selected.eta_minutes - 1,
        },
      },
      "eta_limit",
    );
    assert.deepEqual(await view(token), filled);
    const get = await request("/api/cart", undefined, token);
    assert.equal(get.status, 200);
    assert.deepEqual(await get.json(), filled);
    const api = await request(
      "/api/cart",
      { ...args, constraints: { max_total: null } },
      token,
    );
    assert.equal(api.status, 200);
    const fromApi = cartSnapshotSchema.parse(await api.json());
    assert.equal(fromApi.total, selected.price * 4);
    assert.deepEqual(await view(token), fromApi);
    assert.deepEqual(await view(second.token), isolated);

    step = "saved budget and explicit budget approval";
    await db
      .update(profiles)
      .set({ preferences: { ...profile, budget: 1 } })
      .where(eq(profiles.userId, userId));
    await rejected(token, args, "budget_approval_required");
    const permitted = await add(token, { ...args, allow_budget_overrun: true });
    assert.equal(permitted.total, selected.price * 5);
    assert.equal(permitted.can_checkout, true);

    step = "live profile change preserves stored snapshot";
    const dairy = selected.allergens[0];
    const narrower = dairy
      ? { ...profile, allergens: [...new Set([...profile.allergens, dairy])] }
      : { ...profile, city: "Pune" };
    await db
      .update(profiles)
      .set({ preferences: narrower })
      .where(eq(profiles.userId, userId));
    const changedProfile = await view(token);
    assert.equal(changedProfile.can_checkout, false);
    assert.ok(
      changedProfile.warnings.some(
        (warning) =>
          warning.code === (dairy ? "allergen_excluded" : "city_mismatch"),
      ),
    );
    assert.deepEqual(changedProfile.items, permitted.items);
    assert.equal(changedProfile.revision, permitted.revision);
    assert.deepEqual(
      (await db.select().from(carts).where(eq(carts.userId, userId)))[0]
        .snapshot,
      permitted,
    );
    await db
      .update(profiles)
      .set({ preferences: { ...profile, diet: "jain" } })
      .where(eq(profiles.userId, userId));
    if (!selected.jain_friendly) {
      const changedDiet = await view(token);
      assert.equal(changedDiet.can_checkout, false);
      assert.ok(
        changedDiet.warnings.some(
          (warning) => warning.code === "diet_incompatible",
        ),
      );
      assert.deepEqual(changedDiet.items, permitted.items);
      assert.equal(changedDiet.revision, permitted.revision);
    }
    await db
      .update(profiles)
      .set({ preferences: profile })
      .where(eq(profiles.userId, userId));

    step = "closed and missing item warnings without writes";
    for (const [dish, restaurant, code] of [
      [closedDish, closed, "restaurant_closed"],
      [
        { id: "D9999", name: "Unavailable fixture", price: 42 },
        menu.restaurant,
        "dish_unavailable",
      ],
    ] as const) {
      const fixture = {
        ...permitted,
        restaurant: { id: restaurant.id, name: restaurant.name },
        items: [
          {
            dish_id: dish.id,
            name: dish.name,
            unit_price: dish.price,
            quantity: 1,
          },
        ],
        total: dish.price,
      };
      await db
        .update(carts)
        .set({ snapshot: fixture })
        .where(eq(carts.userId, userId));
      const current = await view(token);
      assert.ok(current.warnings.some((warning) => warning.code === code));
      assert.equal(current.can_checkout, false);
      assert.equal(current.revision, fixture.revision);
      assert.deepEqual(current.items, fixture.items);
      assert.deepEqual(
        (await db.select().from(carts).where(eq(carts.userId, userId)))[0]
          .snapshot,
        fixture,
      );
    }

    step = "explicit restaurant switch";
    await db
      .update(carts)
      .set({ snapshot: permitted })
      .where(eq(carts.userId, userId));
    const other = source.restaurants.find(
      (restaurant) =>
        restaurant.id !== menu.restaurant.id &&
        restaurant.city === profile.city &&
        restaurant.is_open &&
        source.dishes.some(
          (dish) =>
            dish.restaurant_id === restaurant.id &&
            dish.veg_type === "veg" &&
            !dish.allergens.includes("peanut"),
        ),
    );
    const otherDish = source.dishes.find(
      (dish) =>
        dish.restaurant_id === other?.id &&
        dish.veg_type === "veg" &&
        !dish.allergens.includes("peanut"),
    );
    assert.ok(otherDish);
    await rejected(
      token,
      { ...args, dish_id: otherDish.id },
      "restaurant_switch_required",
    );
    assert.deepEqual(await view(token), permitted);
    const switched = await add(token, {
      ...args,
      dish_id: otherDish.id,
      allow_restaurant_switch: true,
    });
    assert.equal(switched.restaurant?.id, other?.id);
    assert.equal(switched.items.length, 1);
    assert.equal(switched.items[0].dish_id, otherDish.id);
    assert.equal(switched.revision, permitted.revision + 1);
    console.log("Gate 2.7 direct MCP cart checks passed.");
  } finally {
    const cleanup = await Promise.allSettled(
      users.map((id) => auth.admin.deleteUser(id)),
    );
    await close();
    const cleaned = cleanup.filter(
      (result) => result.status === "fulfilled" && !result.value.error,
    ).length;
    console.log(`Removed ${cleaned}/${users.length} temporary eval users.`);
    assert.equal(cleaned, users.length);
  }
}

run().catch((error: unknown) => {
  const message =
    error instanceof assert.AssertionError
      ? error.message
      : "Transport or fixture error";
  console.error(`Cart smoke failed during ${step}: ${message}`);
  process.exitCode = 1;
});
