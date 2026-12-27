import { searchResultsSchema } from "../backend/contracts/search";
import { menuResultsSchema } from "../backend/contracts/menu";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { and, eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activePreviewsAt } from "../backend/commerce/confirmation";
import { parseGate1BackendEnv } from "../backend/config/env";
import {
  cartSnapshotSchema,
  evalTokenResponseSchema,
} from "../backend/contracts/gate1";
import {
  orderPreviewDisplaySchema,
  orderPreviewSchema,
} from "../backend/contracts/preview";
import {
  additionalApprovalSchema,
  orderTrackingSchema,
  orderHistorySchema,
  placedOrderSchema,
} from "../backend/contracts/order";
import { migrationDatabase } from "../backend/db/migration-target";
import {
  carts,
  dishes,
  orderPreviews,
  orders,
  profiles,
  restaurants,
} from "../backend/db/schema";
import {
  callCartTool,
  CartRequestError,
  cartTotalText,
} from "../frontend/cart-mcp";
import { OrderPreviewDetails } from "../frontend/order-preview";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:3103");
assert.ok(origin.protocol === "http:" && origin.hostname === "127.0.0.1");
const endpoint = new URL("/mcp", origin);
const checkPlacement = process.argv.includes("--place");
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
  const { db, close } = migrationDatabase();
  const users: string[] = [];
  const suffix = randomInt(900, 1000);
  const restaurantId = `R${suffix}`;
  const dishId = `D9${suffix}`;
  const city = `Preview test ${randomUUID()}`;
  const address = {
    label: "Synthetic delivery address",
    lat: 12.97,
    lng: 77.59,
  };
  let seededCatalogue = false;
  const post = (path: URL, body: object, token?: string) =>
    fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  async function provision() {
    const response = await post(new URL("/api/eval/token", origin), {
      diet: "veg",
      allergens: ["peanut"],
      budget: 10000,
      city,
      address,
    });
    assert.equal(response.status, 200);
    const { token } = evalTokenResponseSchema.parse(await response.json());
    const { data } = await auth.getUser(token);
    assert.ok(data.user?.app_metadata.twiggy_eval);
    users.push(data.user.id);
    return { token, userId: data.user.id };
  }

  const rawFetch = globalThis.fetch;
  const trace: string[] = [];
  globalThis.fetch = (input, init) => {
    if (
      input instanceof URL &&
      input.href === endpoint.href &&
      typeof init?.body === "string"
    ) {
      const request = JSON.parse(init.body);
      if (request.method === "tools/call") trace.push(request.params.name);
    }
    return rawFetch(input, init);
  };
  const preview = async (token: string) =>
    orderPreviewSchema.parse(
      await callCartTool(token, "preview_order", {}, endpoint),
    );
  const place = async (token: string, confirmation_id: string) =>
    placedOrderSchema.parse(
      await callCartTool(token, "place_order", { confirmation_id }, endpoint),
    );
  const placedRows = (owner: string) =>
    db.select().from(orders).where(eq(orders.userId, owner));
  const confirmationRow = async (owner: string, confirmationId: string) =>
    (
      await db
        .select()
        .from(orderPreviews)
        .where(
          and(
            eq(orderPreviews.userId, owner),
            eq(orderPreviews.confirmationId, confirmationId),
          ),
        )
    )[0];
  const previewRows = (owner: string) =>
    db.select().from(orderPreviews).where(eq(orderPreviews.userId, owner));
  const storedCart = async (owner: string) =>
    (await db.select().from(carts).where(eq(carts.userId, owner)))[0].snapshot;
  const assertErrorCode = (code: string) => (error: unknown) =>
    error instanceof CartRequestError && error.code === code;
  try {
    step = "discovery, auth, and empty cart";
    assert.equal(
      (await post(endpoint, { jsonrpc: "2.0", id: 1, method: "tools/list" }))
        .status,
      401,
    );
    const owner = await provision();
    const other = await provision();
    const list = await post(
      endpoint,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      owner.token,
    );
    assert.equal(list.status, 200);
    const { result } = await list.json();
    assert.ok(
      result.tools.some(
        (tool: { name: string; inputSchema?: object; outputSchema?: object }) =>
          tool.name === "preview_order" &&
          tool.inputSchema &&
          tool.outputSchema,
      ),
    );
    if (checkPlacement) {
      step = "placement discovery, auth, and argument validation";
      assert.ok(
        result.tools.some(
          (tool: {
            name: string;
            inputSchema?: object;
            outputSchema?: object;
          }) =>
            tool.name === "place_order" &&
            tool.inputSchema &&
            tool.outputSchema,
        ),
      );
      const body = {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "place_order", arguments: {} },
      };
      assert.equal((await post(endpoint, body)).status, 401);
      for (const args of [
        {},
        { confirmation_id: "malformed" },
        { confirmation_id: randomUUID(), user_id: other.userId },
      ]) {
        const res = await post(
          endpoint,
          { ...body, params: { ...body.params, arguments: args } },
          owner.token,
        );
        assert.equal(res.status, 200);
        const reply = await res.json();
        assert.ok(reply.error || reply.result?.isError);
      }
      await assert.rejects(
        () => place(owner.token, randomUUID()),
        assertErrorCode("confirmation_invalid"),
      );
      assert.equal((await placedRows(owner.userId)).length, 0);
      step = "empty preview";
    }
    await assert.rejects(
      () => preview(owner.token),
      assertErrorCode("cart_empty"),
    );
    assert.equal((await previewRows(owner.userId)).length, 0);
    const foreign = await post(
      endpoint,
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "preview_order",
          arguments: { user_id: other.userId },
        },
      },
      owner.token,
    );
    const foreignPayload = await foreign.json();
    assert.ok(foreignPayload.error || foreignPayload.result?.isError);
    assert.equal((await previewRows(owner.userId)).length, 0);

    step = "isolated catalogue fixture";
    await db.transaction(async (tx) => {
      await tx.insert(restaurants).values({
        id: restaurantId,
        name: "Preview test restaurant",
        city,
        cuisine: "Test",
        description: "",
        lat: address.lat,
        lng: address.lng,
        rating: 4,
        open_hours: "All day",
        is_open: true,
        price_band: 2,
      });
      await tx.insert(dishes).values({
        id: dishId,
        restaurant_id: restaurantId,
        name: "Preview test dish",
        veg_type: "veg",
        jain_friendly: true,
        spice_level: 0,
        allergens: [],
        price: 2000,
        prep_minutes: 18,
        rating: 4,
      });
    });
    seededCatalogue = true;
    if (process.argv.includes("--history")) {
      step = "local eight-tool replay and history";
      const names = [
        "search_restaurants",
        "get_menu",
        "view_cart",
        "add_to_cart",
        "preview_order",
        "place_order",
        "track_order",
        "cancel_order",
        "update_cart",
        "get_order_history",
      ];
      for (const name of names)
        assert.ok(
          result.tools.some((tool: { name: string }) => tool.name === name),
        );
      async function invoke(token: string, name: string, args: object = {}) {
        const response = await post(
          endpoint,
          {
            jsonrpc: "2.0",
            id: 23,
            method: "tools/call",
            params: { name, arguments: args },
          },
          token,
        );
        assert.equal(response.status, 200);
        const { result } = await response.json();
        assert.ok(
          result && !result.isError,
          "Expected successful MCP tool result",
        );
        return result.structuredContent;
      }
      const history = async (token: string, args: object = {}) =>
        orderHistorySchema.parse(await invoke(token, "get_order_history", args))
          .orders;
      assert.deepEqual(await history(owner.token), []);
      assert.deepEqual(await history(other.token), []);
      const search = searchResultsSchema.parse(
        await invoke(owner.token, "search_restaurants", {
          query: "Preview test dish",
        }),
      );
      assert.ok(
        search.restaurants.some(
          (item) =>
            item.id === restaurantId &&
            item.dishes.some((dish) => dish.id === dishId),
        ),
      );
      const menu = menuResultsSchema.parse(
        await invoke(owner.token, "get_menu", { restaurant_id: restaurantId }),
      );
      assert.ok(
        menu.dishes.some((dish) => dish.id === dishId && dish.eligible),
      );
      assert.deepEqual(
        cartSnapshotSchema.parse(await invoke(owner.token, "view_cart")).items,
        [],
      );

      async function checkout(token: string, edit = false) {
        const cart = cartSnapshotSchema.parse(
          await invoke(token, "add_to_cart", { dish_id: dishId, quantity: 1 }),
        );
        if (edit) {
          const updated = cartSnapshotSchema.parse(
            await invoke(token, "update_cart", {
              action: "set_quantity",
              dish_id: dishId,
              quantity: 1,
            }),
          );
          assert.equal(updated.revision, cart.revision + 1);
        }
        const quote = orderPreviewSchema.parse(
          await invoke(token, "preview_order"),
        );
        const receipt = placedOrderSchema.parse(
          await invoke(token, "place_order", {
            confirmation_id: quote.confirmation_id,
          }),
        );
        return receipt.order_id;
      }
      const delivered = await checkout(owner.token, true);
      const cancelled = await checkout(owner.token);
      assert.deepEqual(await history(other.token), []);
      const otherOrder = await checkout(other.token);
      const expected = new Map([
        [delivered, "DELIVERED"],
        [cancelled, "CANCELLED"],
      ]);
      const clock = Date.now();
      const initial = await history(owner.token);
      assert.deepEqual(
        initial.map((order) => order.order_id),
        [cancelled, delivered],
      );
      await db
        .update(orders)
        .set({
          placedAt: new Date(clock - 120000),
          expectedDeliveryAt: new Date(clock - 60000),
        })
        .where(and(eq(orders.userId, owner.userId), eq(orders.id, delivered)));
      const done = orderTrackingSchema.parse(
        await invoke(owner.token, "track_order", { order_id: delivered }),
      );
      assert.equal(done.status, "DELIVERED");
      const stopped = orderTrackingSchema.parse(
        await invoke(owner.token, "cancel_order", { order_id: cancelled }),
      );
      assert.equal(stopped.status, "CANCELLED");
      assert.deepEqual(
        (await history(other.token)).map((order) => order.order_id),
        [otherOrder],
      );

      // PostgreSQL breaks timestamp ties by descending UUID.
      await db
        .update(orders)
        .set({ placedAt: new Date(clock - 180000) })
        .where(eq(orders.userId, owner.userId));
      const tied = await history(owner.token);
      assert.deepEqual(
        tied.map((order) => order.order_id),
        [delivered, cancelled].sort().reverse(),
      );
      for (const summary of tied) {
        assert.equal(summary.status, expected.get(summary.order_id));
        assert.equal(summary.restaurant.id, restaurantId);
        assert.equal(summary.items[0].dish_id, dishId);
        assert.equal(summary.total, 2000);
      }
      assert.deepEqual(
        await history(owner.token, { limit: 1 }),
        tied.slice(0, 1),
      );
      assert.deepEqual(await history(owner.token), tied);
      for (const args of [
        { limit: 51 },
        { limit: 0 },
        { user_id: other.userId },
      ]) {
        const rejected = await post(
          endpoint,
          {
            jsonrpc: "2.0",
            id: 24,
            method: "tools/call",
            params: { name: "get_order_history", arguments: args },
          },
          owner.token,
        );
        const body = await rejected.json();
        assert.ok(body.error || body.result?.isError);
      }
      console.log(
        "All eight required MCP tools and both extensions passed. History verified for two owners, including empty, bounded and tied results.",
      );
      return;
    }
    if (process.argv.includes("--lifecycle")) {
      const lifecycle = async (
        token: string,
        name: "track_order" | "cancel_order",
        orderId: string,
        url = endpoint,
      ) => {
        const response = await post(
          url,
          {
            jsonrpc: "2.0",
            id: 21,
            method: "tools/call",
            params: { name, arguments: { order_id: orderId } },
          },
          token,
        );
        assert.equal(response.status, 200);
        const { result } = await response.json();
        return result;
      };
      const tracked = async (orderId: string, url = endpoint) =>
        orderTrackingSchema.parse(
          (await lifecycle(owner.token, "track_order", orderId, url))
            .structuredContent,
        );
      const alternate = new URL("/mcp", "http://127.0.0.1:3117");
      const placeFresh = async (url = endpoint) => {
        await callCartTool(
          owner.token,
          "add_to_cart",
          { dish_id: dishId, quantity: 1 },
          url,
        );
        const quote = orderPreviewSchema.parse(
          await callCartTool(owner.token, "preview_order", {}, url),
        );
        return placedOrderSchema.parse(
          await callCartTool(
            owner.token,
            "place_order",
            { confirmation_id: quote.confirmation_id },
            url,
          ),
        );
      };
      const timeline = async (orderId: string, fraction: number) => {
        const duration = 1_000_000;
        const clock = Date.now();
        await db
          .update(orders)
          .set({
            placedAt: new Date(clock - duration * fraction),
            expectedDeliveryAt: new Date(clock + duration * (1 - fraction)),
          })
          .where(and(eq(orders.userId, owner.userId), eq(orders.id, orderId)));
      };
      step = "discover tracking and cancellation";
      assert.ok(
        result.tools.some(
          (tool: { name: string }) => tool.name === "track_order",
        ),
      );
      assert.ok(
        result.tools.some(
          (tool: { name: string }) => tool.name === "cancel_order",
        ),
      );
      step = "demo configuration is saved with each new order";
      const primary = await placeFresh();
      const secondary = await placeFresh(alternate);
      const normal = await placeFresh(new URL("/mcp", "http://127.0.0.1:3118"));
      const stored = await placedRows(owner.userId);
      for (const [receipt, seconds] of [
        [primary, 60],
        [secondary, 90],
      ] as const) {
        const row = stored.find((item) => item.id === receipt.order_id);
        assert.ok(row?.accelerated);
        assert.equal(
          (row.expectedDeliveryAt.getTime() - row.placedAt.getTime()) / 1000,
          seconds,
        );
        const details = await tracked(receipt.order_id, alternate);
        assert.equal(details.eta_minutes, receipt.eta_minutes);
        assert.equal(
          details.expected_delivery_at,
          row.expectedDeliveryAt.toISOString(),
        );
        assert.ok(details.accelerated);
      }
      const normalRow = stored.find((item) => item.id === normal.order_id);
      assert.ok(normalRow && !normalRow.accelerated);
      assert.equal(
        normalRow.expectedDeliveryAt.getTime() - normalRow.placedAt.getTime(),
        normal.eta_minutes * 60_000,
      );
      assert.equal(
        (await tracked(normal.order_id, alternate)).accelerated,
        false,
      );
      step = "owner isolation and all delivery stages";
      for (const name of ["track_order", "cancel_order"] as const) {
        const foreign = await lifecycle(other.token, name, primary.order_id);
        const unknown = await lifecycle(other.token, name, randomUUID());
        assert.ok(foreign.isError && unknown.isError);
        assert.deepEqual(foreign._meta, unknown._meta);
        assert.equal(
          foreign._meta["twiggy/cart_error"].code,
          "order_not_found",
        );
      }
      for (const [fraction, state] of [
        [0, "PLACED"],
        [0.05, "ACCEPTED"],
        [0.15, "PREPARING"],
        [0.7, "OUT_FOR_DELIVERY"],
        [1, "DELIVERED"],
      ] as const) {
        await timeline(primary.order_id, fraction);
        const status = await tracked(primary.order_id);
        assert.equal(status.status, state);
        assert.equal(status.can_cancel, fraction < 0.15);
        assert.ok(status.progress_percent >= Math.floor(fraction * 100));
        if (fraction >= 0.15) {
          const blocked = await lifecycle(
            owner.token,
            "cancel_order",
            primary.order_id,
          );
          assert.ok(blocked.isError);
          assert.equal(
            blocked._meta["twiggy/cart_error"].code,
            "cancellation_closed",
          );
          assert.equal(
            orderTrackingSchema.parse(blocked.structuredContent).status,
            state,
          );
        }
      }
      step = "cancel before preparation and persist across server instances";
      await timeline(secondary.order_id, 0.14);
      const cancelled = orderTrackingSchema.parse(
        (await lifecycle(owner.token, "cancel_order", secondary.order_id))
          .structuredContent,
      );
      assert.equal(cancelled.status, "CANCELLED");
      assert.ok(cancelled.cancelled_at);
      await timeline(secondary.order_id, 1);
      const after = await tracked(secondary.order_id, alternate);
      assert.equal(after.status, "CANCELLED");
      assert.equal(after.remaining_seconds, 0);
      assert.equal(after.cancelled_at, cancelled.cancelled_at);
      const repeated = await lifecycle(
        owner.token,
        "cancel_order",
        secondary.order_id,
        alternate,
      );
      assert.ok(!repeated.isError);
      assert.deepEqual(
        orderTrackingSchema.parse(repeated.structuredContent),
        after,
      );
      console.log(
        "Local MCP lifecycle passed: five stages, cutoff, ownership, persisted cancellation and 60/90-second schedules.",
      );
      return;
    }
    async function verifyFinalHigh(other: { token: string; userId: string }) {
      step = "fresh second approval places a high-value order once";
      await db.update(dishes).set({ price: 2001 }).where(eq(dishes.id, dishId));
      await callCartTool(
        other.token,
        "add_to_cart",
        { dish_id: dishId, quantity: 1 },
        endpoint,
      );
      const startHigh = async () => {
        const quote = await preview(other.token);
        return additionalApprovalSchema.parse(
          await callCartTool(
            other.token,
            "place_order",
            {
              confirmation_id: quote.confirmation_id,
            },
            endpoint,
          ),
        );
      };
      step = "issue stage two for expiry test";
      const expired = await startHigh();
      step = "expire the stage-two fixture";
      const clock = Date.now();
      await db
        .update(orderPreviews)
        .set({
          issuedAt: new Date(clock - 2000),
          expiresAt: new Date(clock - 1000),
        })
        .where(
          and(
            eq(orderPreviews.userId, other.userId),
            eq(orderPreviews.confirmationId, expired.confirmation_id),
          ),
        );
      await assert.rejects(
        () => place(other.token, expired.confirmation_id),
        assertErrorCode("confirmation_expired"),
      );
      assert.equal((await placedRows(other.userId)).length, 0);
      step = "issue a fresh stage two after expiry";
      const second = await startHigh();
      step = "race final high-value approvals";
      const final = await Promise.allSettled(
        [1, 2].map(() => place(other.token, second.confirmation_id)),
      );
      const winner = final.find((item) => item.status === "fulfilled");
      assert.equal(winner?.value.total, 2001);
      assert.equal(
        final.filter((item) => item.status === "fulfilled").length,
        1,
      );
      assert.equal((await placedRows(other.userId)).length, 1);
    }
    if (process.argv.includes("--high-only")) {
      await verifyFinalHigh(other);
      console.log("High-value final approval and expiry passed.");
      return;
    }

    trace.length = 0;

    step = "add to displayed total to preview without a cart read";
    const addArgs = {
      dish_id: dishId,
      quantity: 1,
      idempotency_key: "preview-smoke-add",
    };
    const added = cartSnapshotSchema.parse(
      await callCartTool(owner.token, "add_to_cart", addArgs, endpoint),
    );
    assert.equal(cartTotalText(added.total), "Total ₹2000");
    const quote = await preview(owner.token);
    assert.deepEqual(trace, ["add_to_cart", "preview_order"]);
    assert.equal(quote.total, added.total);
    assert.equal(quote.eta_minutes, 18);
    assert.equal(quote.revision, added.revision);
    assert.equal(quote.delivery_address_summary, address.label);
    assert.equal(quote.double_confirmation_required, false);
    assert.equal(quote.items[0].unit_price, 2000);
    assert.equal(quote.items[0].quantity, 1);
    assert.equal(quote.restaurant.id, restaurantId);

    step = "preview rendering without the confirmation ID";
    const visible = orderPreviewDisplaySchema.strip().parse(quote);
    assert.ok(!Object.hasOwn(visible, "confirmation_id"));
    const markup = renderToStaticMarkup(
      createElement(OrderPreviewDetails, { preview: visible }),
    );
    for (const expected of [
      quote.restaurant.name,
      quote.items[0].name,
      "₹2000 each",
      "1 ×",
      "Total ₹2000",
      "18 min",
      address.label,
    ]) {
      assert.ok(markup.includes(expected));
    }
    assert.ok(!markup.includes(quote.confirmation_id));
    console.log(
      "Trace: add_to_cart → Total ₹2000 → preview_order. Zero view_cart calls.",
    );

    step = "persisted binding and exact expiry boundary";
    const rows = await previewRows(owner.userId);
    assert.equal(rows.length, 1);
    const row = rows[0];
    // Compare booleans for ID checks so failure output cannot expose the ID.
    assert.ok(row.confirmationId === quote.confirmation_id);
    assert.equal(row.cartRevision, added.revision);
    assert.equal(row.total, added.total);
    assert.equal(row.stage, 1);
    assert.equal(row.expiresAt.toISOString(), quote.expires_at);
    assert.equal(row.expiresAt.getTime() - row.issuedAt.getTime(), 300_000);
    assert.equal(row.revokedAt, null);
    assert.equal(row.consumedAt, null);
    const active = async (clock: Date) =>
      (
        await db
          .select({ stage: orderPreviews.stage })
          .from(orderPreviews)
          .where(activePreviewsAt(owner.userId, clock))
      ).length;
    assert.equal(await active(new Date(row.expiresAt.getTime() - 1)), 1);
    assert.equal(await active(row.expiresAt), 0);
    await assert.rejects(
      () => preview(other.token),
      assertErrorCode("cart_empty"),
    );
    assert.equal((await previewRows(other.userId)).length, 0);
    assert.deepEqual(await storedCart(owner.userId), added);

    if (checkPlacement) {
      step = "preview without approval and cross-user confirmation";
      assert.ok(!trace.includes("place_order"));
      assert.equal((await placedRows(owner.userId)).length, 0);
      await assert.rejects(
        () => place(other.token, quote.confirmation_id),
        assertErrorCode("confirmation_invalid"),
      );
      assert.equal((await placedRows(other.userId)).length, 0);
      assert.equal(
        (await confirmationRow(owner.userId, quote.confirmation_id)).consumedAt,
        null,
      );
      assert.deepEqual(await storedCart(owner.userId), added);
    }

    step = "authoritative repricing and high-value flag";
    await db.update(dishes).set({ price: 2001 }).where(eq(dishes.id, dishId));
    const high = await preview(owner.token);
    assert.equal(high.double_confirmation_required, true);
    assert.equal(high.total, 2001);
    assert.equal(high.items[0].unit_price, 2001);
    assert.equal(high.revision, added.revision);
    assert.deepEqual(await storedCart(owner.userId), added);

    let pending: ReturnType<typeof additionalApprovalSchema.parse> | undefined;
    if (checkPlacement) {
      step =
        "high-value first approval consumes one ID without placing an order";
      const race = await Promise.allSettled(
        [1, 2].map(() =>
          callCartTool(
            owner.token,
            "place_order",
            { confirmation_id: high.confirmation_id },
            endpoint,
          ),
        ),
      );
      const accepted = race.filter((result) => result.status === "fulfilled");
      const rejected = race.filter((result) => result.status === "rejected");
      assert.equal(accepted.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(assertErrorCode("confirmation_used")(rejected[0].reason));
      pending = additionalApprovalSchema.parse(accepted[0].value);
      assert.ok(pending.confirmation_id !== high.confirmation_id);
      assert.equal(pending.expires_at, high.expires_at);
      await assert.rejects(
        () => place(other.token, pending!.confirmation_id),
        assertErrorCode("confirmation_invalid"),
      );
      assert.equal((await placedRows(owner.userId)).length, 0);
      assert.deepEqual(await storedCart(owner.userId), added);
    }

    step =
      "idempotent replay leaves previews active; committed cart edit revokes them";
    await callCartTool(owner.token, "add_to_cart", addArgs, endpoint);
    assert.equal(await active(new Date()), checkPlacement ? 1 : 2);
    const edit = cartSnapshotSchema.parse(
      await callCartTool(
        owner.token,
        "add_to_cart",
        { dish_id: dishId, quantity: 1 },
        endpoint,
      ),
    );
    assert.equal(edit.revision, added.revision + 1);
    assert.equal(await active(new Date()), 0);
    assert.ok(
      (await previewRows(owner.userId)).every(
        (record) => record.revokedAt !== null || record.consumedAt !== null,
      ),
    );

    step = "preview independently rechecks a new closure";
    trace.length = 0;
    await db
      .update(restaurants)
      .set({ is_open: false })
      .where(eq(restaurants.id, restaurantId));
    await assert.rejects(
      () => preview(owner.token),
      assertErrorCode("restaurant_closed"),
    );
    assert.deepEqual(trace, ["preview_order"]);
    assert.equal(
      (await previewRows(owner.userId)).length,
      checkPlacement ? 3 : 2,
    );
    assert.deepEqual(await storedCart(owner.userId), edit);
    console.log(
      "Direct preview MCP checks passed, including expiry, repricing, edit revocation and newly closed restaurant rejection.",
    );

    if (checkPlacement) {
      step = "placement rejects stale confirmation after cart edit";
      await assert.rejects(
        () => place(owner.token, quote.confirmation_id),
        assertErrorCode("confirmation_changed"),
      );
      await db
        .update(restaurants)
        .set({ is_open: true })
        .where(eq(restaurants.id, restaurantId));
      await db.update(dishes).set({ price: 1000 }).where(eq(dishes.id, dishId));

      step = "placement rejects a controlled expired confirmation";
      const expiring = await preview(owner.token);
      const now = Date.now();
      await db
        .update(orderPreviews)
        .set({
          issuedAt: new Date(now - 301_000),
          expiresAt: new Date(now - 1000),
        })
        .where(
          and(
            eq(orderPreviews.userId, owner.userId),
            eq(orderPreviews.confirmationId, expiring.confirmation_id),
          ),
        );
      await assert.rejects(
        () => place(owner.token, expiring.confirmation_id),
        assertErrorCode("confirmation_expired"),
      );
      assert.equal(
        (await confirmationRow(owner.userId, expiring.confirmation_id))
          .consumedAt,
        null,
      );

      step = "placement rechecks closure and changed quote";
      const reviewed = await preview(owner.token);
      assert.equal(reviewed.total, 2000);
      await db
        .update(restaurants)
        .set({ is_open: false })
        .where(eq(restaurants.id, restaurantId));
      await assert.rejects(
        () => place(owner.token, reviewed.confirmation_id),
        assertErrorCode("restaurant_closed"),
      );
      await db
        .update(restaurants)
        .set({ is_open: true })
        .where(eq(restaurants.id, restaurantId));
      await db.update(dishes).set({ price: 999 }).where(eq(dishes.id, dishId));
      await assert.rejects(
        () => place(owner.token, reviewed.confirmation_id),
        assertErrorCode("confirmation_changed"),
      );
      await db.update(dishes).set({ price: 1000 }).where(eq(dishes.id, dishId));

      step =
        "placement rejects a changed destination at the same total and ETA";
      const [saved] = await db
        .select({ preferences: profiles.preferences })
        .from(profiles)
        .where(eq(profiles.userId, owner.userId));
      await db
        .update(profiles)
        .set({
          preferences: {
            ...saved.preferences,
            address: { ...address, label: "Different delivery address" },
          },
        })
        .where(eq(profiles.userId, owner.userId));
      await assert.rejects(
        () => place(owner.token, reviewed.confirmation_id),
        assertErrorCode("confirmation_changed"),
      );
      await db
        .update(profiles)
        .set({ preferences: saved.preferences })
        .where(eq(profiles.userId, owner.userId));
      assert.equal((await placedRows(owner.userId)).length, 0);
      assert.equal(
        (await confirmationRow(owner.userId, reviewed.confirmation_id))
          .consumedAt,
        null,
      );
      assert.deepEqual(await storedCart(owner.userId), edit);

      step = "explicit placement at ₹2,000 under concurrent retries";
      const approved = await preview(owner.token);
      const sibling = await preview(owner.token);
      assert.equal(approved.total, 2000);
      assert.equal(approved.double_confirmation_required, false);
      assert.equal((await placedRows(owner.userId)).length, 0);
      if (pending)
        await assert.rejects(
          () => place(owner.token, pending!.confirmation_id),
          assertErrorCode("confirmation_changed"),
        );
      const approvedRow = await confirmationRow(
        owner.userId,
        approved.confirmation_id,
      );
      assert.ok(approvedRow.quote);
      const collision = randomUUID();
      const nowForFixture = new Date();
      await db.insert(orders).values({
        id: collision,
        userId: owner.userId,
        confirmationId: approved.confirmation_id,
        quote: approvedRow.quote,
        placedAt: nowForFixture,
        expectedDeliveryAt: nowForFixture,
      });
      try {
        await assert.rejects(
          () => place(owner.token, approved.confirmation_id),
          assertErrorCode("cart_unavailable"),
        );
        assert.equal(
          (await confirmationRow(owner.userId, approved.confirmation_id))
            .consumedAt,
          null,
        );
        assert.deepEqual(await storedCart(owner.userId), edit);
      } finally {
        await db
          .delete(orders)
          .where(
            and(eq(orders.id, collision), eq(orders.userId, owner.userId)),
          );
      }
      const concurrent = await Promise.allSettled([
        place(owner.token, approved.confirmation_id),
        place(owner.token, approved.confirmation_id),
      ]);
      const successful = concurrent.flatMap((outcome) =>
        outcome.status === "fulfilled" ? [outcome.value] : [],
      );
      const denied = concurrent.flatMap((outcome) =>
        outcome.status === "rejected" ? [outcome.reason] : [],
      );
      assert.equal(successful.length, 1);
      assert.equal(denied.length, 1);
      assert.ok(assertErrorCode("confirmation_used")(denied[0]));
      const [receipt] = successful;
      assert.equal(receipt.total, approved.total);
      assert.equal(receipt.eta_minutes, approved.eta_minutes);
      assert.equal(receipt.status, "PLACED");
      assert.equal(receipt.can_cancel, true);
      assert.ok(!Object.hasOwn(receipt, "confirmation_id"));
      await assert.rejects(
        () => place(owner.token, approved.confirmation_id),
        assertErrorCode("confirmation_used"),
      );
      await assert.rejects(
        () => place(owner.token, sibling.confirmation_id),
        assertErrorCode("confirmation_changed"),
      );
      const persisted = await placedRows(owner.userId);
      assert.equal(persisted.length, 1);
      assert.ok(persisted[0].id === receipt.order_id);
      assert.ok(persisted[0].confirmationId === approved.confirmation_id);
      assert.equal(persisted[0].quote.order.total, approved.total);
      assert.equal(
        persisted[0].expectedDeliveryAt.getTime() -
          persisted[0].placedAt.getTime(),
        approved.eta_minutes * 60_000,
      );
      assert.ok(
        (await confirmationRow(owner.userId, approved.confirmation_id))
          .consumedAt instanceof Date,
      );
      assert.ok(
        (await confirmationRow(owner.userId, sibling.confirmation_id))
          .revokedAt instanceof Date,
      );
      const cleared = cartSnapshotSchema.parse(
        await callCartTool(owner.token, "view_cart", {}, endpoint),
      );
      assert.deepEqual(cleared.items, []);
      assert.equal(cleared.revision, edit.revision + 1);
      const [clearedRow] = await db
        .select()
        .from(carts)
        .where(eq(carts.userId, owner.userId));
      assert.deepEqual(clearedRow.constraints, {});
      assert.equal(clearedRow.approvedTotal, null);
      assert.equal((await placedRows(other.userId)).length, 0);
      await verifyFinalHigh(other);
      console.log(
        "Direct MCP checkout passed at ₹2,000 and ₹2,001, including rollback and second-stage races.",
      );
    }
  } finally {
    globalThis.fetch = rawFetch;
    try {
      if (seededCatalogue) {
        await db.transaction(async (tx) => {
          await tx
            .delete(dishes)
            .where(
              and(
                eq(dishes.id, dishId),
                eq(dishes.restaurant_id, restaurantId),
              ),
            );
          await tx
            .delete(restaurants)
            .where(
              and(eq(restaurants.id, restaurantId), eq(restaurants.city, city)),
            );
        });
        console.log("Removed temporary catalogue fixtures.");
      }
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
}

run().catch((error: unknown) => {
  console.error(
    `Preview smoke failed during ${step}: ${error instanceof Error ? error.name : "unknown error"}`,
  );
  if (error instanceof CartRequestError)
    console.error("MCP error code", error.code, error.status);
  if (
    error instanceof Error &&
    error.cause &&
    typeof error.cause === "object" &&
    "code" in error.cause
  )
    console.error("Fixture error code", error.cause.code);
  process.exitCode = 1;
});
