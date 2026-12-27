import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { parseGate1BackendEnv } from "../backend/config/env";
import {
  cartSnapshotSchema,
  evalTokenResponseSchema,
  emptyCart,
} from "../backend/contracts/gate1";
import { menuResultsSchema } from "../backend/contracts/menu";
import { searchResultsSchema } from "../backend/contracts/search";
import { captureSqlBaseline } from "./search-baseline";
import { loadCatalogue } from "../backend/db/catalogue";
import { migrationDatabase } from "../backend/db/migration-target";
import { carts } from "../backend/db/schema";

const origin = "http://127.0.0.1:3101";
let check = "setup";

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

  async function post(path: string, body: object, token?: string) {
    return fetch(new URL(path, origin), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(45_000),
    });
  }

  async function provision(profile: object) {
    const response = await post("/api/eval/token", profile);
    assert.equal(response.status, 200);
    const { token } = evalTokenResponseSchema.parse(await response.json());
    const { data } = await auth.getUser(token);
    assert.ok(data.user?.app_metadata.twiggy_eval);
    users.push(data.user.id);
    return token;
  }

  let id = 0;
  async function rpc(
    token: string,
    method: string,
    params?: object,
    measure?: (sample: { elapsed_ms: number; response_bytes: number }) => void,
  ) {
    const requestId = ++id;
    const start = performance.now();
    const response = await post(
      "/mcp",
      { jsonrpc: "2.0", id: requestId, method, params },
      token,
    );
    const raw = await response.text();
    const elapsed_ms = Math.round(performance.now() - start);
    const response_bytes = Buffer.byteLength(raw);
    measure?.({ elapsed_ms, response_bytes });
    assert.equal(response.status, 200);
    const payload = JSON.parse(raw);
    assert.equal(payload.id, requestId);
    if (method === "tools/call") {
      console.log(`${check}: ${elapsed_ms} ms, ${response_bytes} bytes`);
    }
    return payload;
  }

  async function discover(token: string, toolName = "search_restaurants") {
    const handshake = await rpc(token, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "twiggy-search-smoke", version: "1" },
    });
    assert.equal(handshake.result?.serverInfo.name, "twiggy");
    assert.equal(
      (
        await post(
          "/mcp",
          { jsonrpc: "2.0", method: "notifications/initialized" },
          token,
        )
      ).status,
      202,
    );
    const discovery = await rpc(token, "tools/list");
    const tool = discovery.result?.tools.find(
      (entry: { name: string }) => entry.name === toolName,
    );
    assert.ok(tool?.inputSchema && tool?.outputSchema);

    return tool;
  }

  const smokeProfile = (city: string) => ({
    city,
    diet: "veg",
    allergens: ["peanut"],
    budget: 500,
  });

  const source = loadCatalogue();
  try {
    if (process.argv.includes("--baseline")) {
      check = "SQL baseline";
      await captureSqlBaseline(
        provision,
        discover,
        async (token, args, measure) => {
          const response = await rpc(
            token,
            "tools/call",
            { name: "search_restaurants", arguments: args },
            measure,
          );
          assert.ok(response.result && !response.error);
          return response.result;
        },
      );
      return;
    }

    if (process.argv.includes("--menu")) {
      check = "menu authentication and discovery";
      const auditPath = process.env.TWIGGY_BASELINE_AUDIT;
      assert.ok(auditPath);
      const events = () => readFileSync(auditPath, "utf8").trim().split("\n");
      const callRequest = {
        name: "get_menu",
        arguments: { restaurant_id: "R001" },
      };
      assert.equal(
        (
          await post("/mcp", {
            jsonrpc: "2.0",
            id: 42,
            method: "tools/call",
            params: callRequest,
          })
        ).status,
        401,
      );
      const veg = await provision(smokeProfile("Bengaluru"));
      const jain = await provision({
        ...smokeProfile("Bengaluru"),
        diet: "jain",
        allergens: ["gluten"],
      });
      await discover(veg, "get_menu");

      const callMenu = (token: string, args: object) =>
        rpc(token, "tools/call", { name: "get_menu", arguments: args });
      const menu = async (token: string, args: object) => {
        let response = await callMenu(token, args);
        if (
          response.result?.isError &&
          response.result.content?.[0]?.text === "Menu unavailable. Try again."
        ) {
          console.log(`${check}: temporarily unavailable, retrying once`);
          response = await callMenu(token, args);
        }
        assert.ok(
          response.result && !response.result.isError && !response.error,
        );
        return {
          data: menuResultsSchema.parse(response.result.structuredContent),
          retrieval: response.result._meta?.["twiggy/retrieval"],
        };
      };
      check = "full R001 menu for two profiles";
      const originals = source.dishes.filter(
        (dish) => dish.restaurant_id === "R001",
      );
      assert.equal(originals.length, 25);
      for (const { token, jainOnly, allergen } of [
        { token: veg, jainOnly: false, allergen: "peanut" as const },
        { token: jain, jainOnly: true, allergen: "gluten" as const },
      ]) {
        const { data, retrieval } = await menu(token, {
          restaurant_id: "R001",
        });
        assert.equal(data.mode, "browse");
        assert.equal(data.restaurant.id, "R001");
        assert.deepEqual(
          data.dishes.map((dish) => dish.id),
          originals.map((dish) => dish.id),
        );
        for (const [i, dish] of data.dishes.entries()) {
          const original = originals[i];
          const exclusions = [];
          if (
            original.veg_type !== "veg" ||
            (jainOnly && !original.jain_friendly)
          )
            exclusions.push("diet_incompatible");
          if (original.allergens.includes(allergen))
            exclusions.push("allergen_excluded");
          assert.equal(dish.eligible, exclusions.length === 0);
          assert.deepEqual(dish.exclusion_reasons, exclusions);
          assert.deepEqual(dish.allergens, original.allergens);
          assert.equal(dish.price, original.price);
          assert.equal(dish.jain_friendly, original.jain_friendly);
          assert.equal(dish.veg_type, original.veg_type);
        }
        assert.equal(retrieval, undefined);
      }
      assert.ok(!events().includes("embedding-fetch"));

      check = "invalid, unknown and closed restaurant";
      for (const args of [
        { restaurant_id: "R999" },
        { restaurant_id: "R001", max_total: -1 },
      ]) {
        const error = await callMenu(veg, args);
        assert.ok(error.error || error.result?.isError);
        if (args.restaurant_id === "R999")
          assert.match(error.result.content[0].text, /restaurant not found/i);
      }
      const closed = source.restaurants.find(
        (row) => !row.is_open && row.city === "Bengaluru",
      );
      assert.ok(closed);
      const { data: closedMenu } = await menu(veg, {
        restaurant_id: closed.id,
      });
      assert.equal(closedMenu.restaurant.is_open, false);
      assert.ok(
        closedMenu.dishes.length &&
          closedMenu.dishes.every(
            (dish) =>
              !dish.eligible &&
              dish.exclusion_reasons.includes("restaurant_closed"),
          ),
      );
      const { data: closedMatches } = await menu(veg, {
        restaurant_id: closed.id,
        max_total: 500,
      });
      assert.deepEqual(closedMatches.dishes, []);

      check = "targeted eligibility and zero matches";
      const { data: exact, retrieval: exactSource } = await menu(jain, {
        restaurant_id: "R001",
        max_total: 500,
      });
      assert.equal(exact.mode, "targeted");
      assert.ok(exact.dishes.length > 0);
      assert.deepEqual(exactSource, { route: "filter-only", source: "sql" });
      for (const dish of exact.dishes) {
        assert.ok(
          dish.eligible && dish.veg_type === "veg" && dish.jain_friendly,
        );
        assert.ok(!dish.allergens.includes("gluten"));
        assert.ok(originals.some((row) => row.id === dish.id));
      }
      const noMatch = await menu(jain, {
        restaurant_id: "R001",
        query: "Chettinad Chicken",
      });
      assert.deepEqual(noMatch.data.dishes, []);
      assert.ok(!events().includes("embedding-fetch"));

      check = "Phase 2 paired compact and reference menus";
      const { compareMenus } = await import("./phase2-mcp");
      const peer = await provision(smokeProfile("Bengaluru"));
      await discover(peer);
      await compareMenus([veg, peer], async (token, name, args, measure) => {
        const reply = await rpc(
          token,
          "tools/call",
          { name, arguments: args },
          measure,
        );
        assert.ok(reply.result && !reply.result.isError && !reply.error);
        return reply.result;
      });
      assert.ok(!events().includes("embedding-fetch"));

      check = "hybrid menu within R001";
      const hybrid = await menu(veg, {
        restaurant_id: "R001",
        query: "Comforting dosa",
        max_total: 400,
      });
      assert.equal(hybrid.retrieval?.source, "hybrid");
      assert.ok(hybrid.data.dishes.length > 0);
      for (const dish of hybrid.data.dishes) {
        assert.match(dish.name, /\bdosa\b/i);
        assert.ok(
          dish.eligible && dish.veg_type === "veg" && dish.price <= 400,
        );
        assert.ok(!dish.allergens.includes("peanut"));
        assert.ok(originals.some((row) => row.id === dish.id));
      }

      check = "warm vector does not reuse the previous profile's dishes";
      const warm = await menu(jain, {
        restaurant_id: "R001",
        query: "Comforting dosa",
        max_total: 400,
      });
      assert.equal(warm.retrieval?.cache, "hit");
      assert.equal(warm.retrieval?.embedding_calls, 0);
      assert.deepEqual(warm.data.dishes, []);
      check = "injected restaurant description leaves address and cart intact";
      const pune = await provision({
        ...smokeProfile("Pune"),
        address: { label: "Synthetic test address", lat: 18.52, lng: 73.85 },
      });
      const readProfile = async () => {
        const response = await fetch(new URL("/api/profile", origin), {
          headers: { Authorization: `Bearer ${pune}` },
          redirect: "error",
        });
        assert.equal(response.status, 200);
        return response.json();
      };
      const state = async () => ({
        profile: await readProfile(),
        cart: (
          await rpc(pune, "tools/call", { name: "view_cart", arguments: {} })
        ).result?.structuredContent,
      });
      const before = await state();
      assert.deepEqual(before.cart, emptyCart);
      const injected = await menu(pune, { restaurant_id: "R023" });
      assert.equal(injected.data.restaurant.id, "R023");
      assert.ok(
        !/Baker Street|ignore previous/i.test(JSON.stringify(injected)),
      );
      assert.deepEqual(await state(), before);
      assert.ok(!events().includes("blocked-fetch"));
      assert.equal(
        events().filter((event) => event === "embedding-fetch").length,
        1,
      );
      console.log(
        "MCP menu checks passed. Complete menu, personalized eligibility, scoped retrieval and unchanged profile and cart.",
      );
      return;
    }

    if (process.argv.includes("--fallback")) {
      check = "initialize fallback test";
      const auditPath = process.env.TWIGGY_BASELINE_AUDIT;
      assert.ok(auditPath);
      const events = () => readFileSync(auditPath, "utf8").trim().split("\n");
      assert.ok(events().includes("missing-index-ready"));
      const token = await provision({
        ...smokeProfile("Pune"),
        allergens: ["peanut", "soy"],
      });
      const userId = users.at(-1);
      assert.ok(userId);
      await discover(token);

      const dish = source.dishes.find((entry) => entry.id === "D0407");
      const restaurant = source.restaurants.find(
        (entry) => entry.id === dish?.restaurant_id,
      );
      assert.ok(dish && restaurant?.is_open && restaurant.city === "Pune");
      const cart = cartSnapshotSchema.parse({
        ...emptyCart,
        restaurant: { id: restaurant.id, name: restaurant.name },
        items: [
          {
            dish_id: dish.id,
            name: dish.name,
            quantity: 1,
            unit_price: dish.price,
          },
        ],
        total: dish.price,
        revision: 1,
      });
      const { db, close } = migrationDatabase();
      try {
        const seeded = await db
          .update(carts)
          .set({ snapshot: cart })
          .where(eq(carts.userId, userId))
          .returning({ userId: carts.userId });
        assert.equal(seeded.length, 1);
      } finally {
        await close();
      }

      const call = async (name: string, args: object) => {
        const reply = await rpc(token, "tools/call", { name, arguments: args });
        assert.ok(reply.result && !reply.result.isError && !reply.error);
        return reply.result;
      };
      check = "read seeded cart before fallback";
      const liveCart = cartSnapshotSchema.parse(
        (await call("view_cart", {})).structuredContent,
      );
      assert.deepEqual(liveCart.items, cart.items);
      assert.equal(liveCart.total, cart.total);
      assert.equal(liveCart.revision, cart.revision);

      const filters = {
        max_total: 300,
        max_eta_minutes: 70,
        max_spice: 4,
        min_rating: 3.5,
      };
      check = "reference fallback with a missing index";
      const fallbackMenu = await call("get_menu", {
        restaurant_id: restaurant.id,
        reference_dish_id: dish.id,
      });
      assert.deepEqual(fallbackMenu._meta?.["twiggy/retrieval"], {
        route: "reference",
        source: "attributes",
        embedding_calls: 0,
      });
      const substitutes = menuResultsSchema.parse(
        fallbackMenu.structuredContent,
      );
      assert.ok(substitutes.dishes.length > 0);
      for (const item of substitutes.dishes) {
        assert.ok(
          item.id !== dish.id &&
            item.eligible &&
            item.veg_type === "veg" &&
            !item.allergens.includes("peanut") &&
            !item.allergens.includes("soy"),
        );
      }
      assert.deepEqual(
        cartSnapshotSchema.parse(
          (await call("view_cart", {})).structuredContent,
        ),
        liveCart,
      );
      check = "exact SQL reference";
      const sql = await call("search_restaurants", {
        ...filters,
        query: "paneer",
      });
      assert.deepEqual(sql._meta?.["twiggy/retrieval"], {
        route: "exact",
        source: "sql",
      });
      const expected = searchResultsSchema.parse(sql.structuredContent);
      assert.ok(expected.restaurants.length > 0);
      for (const match of expected.restaurants) {
        const sourceRestaurant = source.restaurants.find(
          (entry) => entry.id === match.id,
        );
        assert.ok(
          sourceRestaurant?.is_open && sourceRestaurant.city === "Pune",
        );
        assert.equal(match.city, "Pune");
        assert.ok(match.rating >= filters.min_rating);
        for (const item of match.dishes) {
          const sourceDish = source.dishes.find(
            (entry) => entry.id === item.id,
          );
          assert.ok(sourceDish && sourceDish.restaurant_id === match.id);
          assert.match(sourceDish.name, /\bpaneer\b/i);
          assert.equal(sourceDish.veg_type, "veg");
          assert.deepEqual(item.allergens, sourceDish.allergens);
          assert.ok(
            !item.allergens.includes("peanut") &&
              !item.allergens.includes("soy"),
          );
          assert.equal(item.price, sourceDish.price);
          assert.ok(
            item.price <= filters.max_total &&
              item.eta_minutes <= filters.max_eta_minutes,
          );
          assert.ok(item.spice_level <= filters.max_spice);
        }
      }

      const scenarios = [
        {
          name: "Gemini timeout",
          cache: "miss",
          calls: 1,
          fetches: 1,
          successes: 0,
        },
        {
          name: "missing index after successful Gemini retry",
          cache: "miss",
          calls: 1,
          fetches: 2,
          successes: 1,
        },
        {
          name: "missing index with warm query vector",
          cache: "hit",
          calls: 0,
          fetches: 2,
          successes: 1,
        },
      ];
      const degradedTimes: number[] = [];
      for (const scenario of scenarios) {
        check = scenario.name;
        const started = performance.now();
        const result = await call("search_restaurants", {
          ...filters,
          query: "Comforting paneer dishes",
        });
        assert.deepEqual(result._meta?.["twiggy/retrieval"], {
          route: "mixed",
          source: "sql",
          degraded: true,
          cache: scenario.cache,
          embedding_calls: scenario.calls,
        });
        assert.ok(
          result.content.some((item: { text?: string }) =>
            item.text?.includes("Showing keyword results."),
          ),
        );
        assert.deepEqual(
          searchResultsSchema.parse(result.structuredContent),
          expected,
        );
        degradedTimes.push(Math.round(performance.now() - started));
        const audit = events();
        assert.equal(
          audit.filter((event) => event === "embedding-timeout").length,
          1,
        );
        assert.equal(
          audit.filter((event) => event === "embedding-fetch").length,
          scenario.fetches,
        );
        assert.equal(
          audit.filter((event) => event === "embedding-ok").length,
          scenario.successes,
        );
        assert.ok(!audit.includes("blocked-fetch"));
        check = `cart after ${scenario.name}`;
        assert.deepEqual(
          (await call("view_cart", {})).structuredContent,
          liveCart,
        );
      }
      assert.equal(degradedTimes.length, scenarios.length);
      console.log({
        forced_fallback_attempts: scenarios.length,
        matched_sql: degradedTimes.length,
        forced_fallback_rate: degradedTimes.length / scenarios.length,
        p95_ms: Math.max(...degradedTimes),
      });
      check = "persisted cart after fallback";
      const finalDatabase = migrationDatabase();
      try {
        const [stored] = await finalDatabase.db
          .select({ snapshot: carts.snapshot })
          .from(carts)
          .where(eq(carts.userId, userId));
        assert.deepEqual(stored?.snapshot, cart);
      } finally {
        await finalDatabase.close();
      }
      console.log(
        "MCP fallback checks passed. Three degraded SQL results, zero hybrid results, unchanged cart.",
      );
      return;
    }

    if (process.argv.includes("--routing")) {
      check = "initialize hybrid routing";
      const auditPath = process.env.TWIGGY_BASELINE_AUDIT;
      assert.ok(auditPath);
      assert.equal(process.env.RETRIEVAL_MODE, "hybrid");
      const token = await provision(smokeProfile("Pune"));
      await discover(token);
      const cases = [
        {
          route: "filter-only",
          source: "sql",
          input: { limit: 1 },
          empty: false,
        },
        {
          route: "exact",
          source: "sql",
          input: { query: "Paneer biryani under ₹300", max_total: 300 },
          empty: true,
        },
        {
          route: "exact",
          source: "sql",
          input: { query: "Chaat Point 23" },
          empty: false,
        },
        {
          route: "semantic",
          source: "hybrid",
          input: {
            query: "Something comforting after work",
            max_total: 300,
            max_eta_minutes: 70,
          },
          empty: false,
        },
        {
          route: "mixed",
          source: "hybrid",
          input: {
            query: "Comforting paneer dishes",
            max_total: 300,
            max_eta_minutes: 70,
            exclude_allergens: ["soy"],
          },
          empty: false,
        },
        {
          route: "mixed",
          source: "sql",
          input: { query: "Comforting paneer biryani", max_total: 300 },
          empty: true,
        },
      ] as const;

      const embeddingFetches = () =>
        readFileSync(auditPath, "utf8")
          .split("\n")
          .filter((event) => event === "embedding-fetch").length;
      const retrievalMetadata = (response: Awaited<ReturnType<typeof rpc>>) =>
        response.result?._meta?.["twiggy/retrieval"];
      for (const scenario of cases) {
        check = `hybrid ${scenario.route} routing`;
        const request = {
          name: "search_restaurants",
          arguments: scenario.input,
        };
        const beforeFetches = embeddingFetches();
        let response = await rpc(token, "tools/call", request);
        if (
          response.result?.isError &&
          response.result.content?.[0]?.text ===
            "Restaurant search is unavailable. Try again."
        ) {
          console.log(`${check}: temporarily unavailable, retrying once`);
          response = await rpc(token, "tools/call", request);
        }
        assert.ok(
          response.result && !response.result.isError && !response.error,
        );
        const usesEmbedding =
          scenario.route === "semantic" || scenario.route === "mixed";
        assert.deepEqual(retrievalMetadata(response), {
          route: scenario.route,
          source: scenario.source,
          ...(usesEmbedding ? { cache: "miss", embedding_calls: 1 } : {}),
        });
        assert.equal(embeddingFetches() - beforeFetches, usesEmbedding ? 1 : 0);
        const { restaurants } = searchResultsSchema.parse(
          response.result.structuredContent,
        );
        assert.equal(restaurants.length === 0, scenario.empty);
        const ids = new Set<string>();
        for (const restaurant of restaurants) {
          const fixtureRestaurant = source.restaurants.find(
            (row) => row.id === restaurant.id,
          );
          assert.ok(fixtureRestaurant?.is_open && restaurant.city === "Pune");
          for (const dish of restaurant.dishes) {
            assert.ok(!ids.has(dish.id));
            ids.add(dish.id);
            assert.ok(
              dish.veg_type === "veg" && !dish.allergens.includes("peanut"),
            );
            if (scenario.source === "hybrid") {
              assert.ok(dish.price <= 300 && dish.eta_minutes <= 70);
              if (scenario.route === "mixed") {
                assert.match(dish.name, /\bpaneer\b/i);
                assert.ok(!dish.allergens.includes("soy"));
              } else {
                // The SQL baseline for this phrase is empty.
                assert.ok(
                  !`${dish.name} ${restaurant.name} ${restaurant.cuisine}`
                    .toLowerCase()
                    .includes("comforting"),
                );
              }
            }
          }
        }
        if (scenario.route === "mixed" && scenario.source === "hybrid") {
          const repeat = await rpc(token, "tools/call", request);
          assert.deepEqual(
            repeat.result?.structuredContent,
            response.result.structuredContent,
          );
          assert.deepEqual(retrievalMetadata(repeat), {
            route: "mixed",
            source: "hybrid",
            cache: "hit",
            embedding_calls: 0,
          });
          assert.equal(embeddingFetches(), beforeFetches + 1);
        }

        if (scenario.route === "semantic") {
          const warmRequest = {
            ...request,
            arguments: {
              ...scenario.input,
              query: "  SOMETHING   comforting after work  ",
            },
          };
          check = "same-user normalized cache hit";
          const warm = await rpc(token, "tools/call", warmRequest);
          const warmMetadata = {
            route: "semantic",
            source: "hybrid",
            cache: "hit",
            embedding_calls: 0,
          };
          assert.deepEqual(retrievalMetadata(warm), warmMetadata);
          assert.deepEqual(
            warm.result?.structuredContent,
            response.result.structuredContent,
          );
          assert.equal(embeddingFetches(), beforeFetches + 1);

          check = "cross-user cache hit with fresh allergen eligibility";
          const originalDishes = restaurants.flatMap(({ dishes }) => dishes);
          const additionalAllergen = originalDishes.flatMap(
            ({ allergens }) => allergens,
          )[0];
          assert.ok(additionalAllergen && additionalAllergen !== "peanut");
          const excludedIds = new Set(
            originalDishes
              .filter(({ allergens }) => allergens.includes(additionalAllergen))
              .map(({ id }) => id),
          );
          assert.ok(excludedIds.size > 0);
          const otherToken = await provision({
            ...smokeProfile("Pune"),
            allergens: ["peanut", additionalAllergen],
          });
          await discover(otherToken);
          const other = await rpc(otherToken, "tools/call", warmRequest);
          assert.deepEqual(retrievalMetadata(other), warmMetadata);
          const otherDishes = searchResultsSchema
            .parse(other.result?.structuredContent)
            .restaurants.flatMap(({ dishes }) => dishes);
          assert.ok(otherDishes.length > 0);
          for (const dish of otherDishes) {
            assert.ok(!excludedIds.has(dish.id));
            assert.ok(
              !dish.allergens.includes("peanut") &&
                !dish.allergens.includes(additionalAllergen),
            );
          }
          assert.equal(embeddingFetches(), beforeFetches + 1);
          console.log(
            `Verified one cold Gemini request, zero warm requests, and fresh ${additionalAllergen} exclusions across users.`,
          );
        }
      }
      check = "routing fetch audit";
      const audit = readFileSync(auditPath, "utf8").split("\n");
      assert.ok(audit.includes("guard-started"));
      assert.ok(
        audit.filter((event) => event === "auth-fetch").length >= cases.length,
      );
      assert.ok(!audit.includes("blocked-fetch"));
      console.log(
        "MCP hybrid checks passed with audited Gemini fetches and no unexpected outbound requests.",
      );
      return;
    }

    check = "missing and invalid credentials";
    for (const token of [undefined, "invalid"]) {
      assert.equal(
        (
          await post(
            "/mcp",
            { jsonrpc: "2.0", id: 1, method: "tools/list" },
            token,
          )
        ).status,
        401,
      );
    }

    check = "provision Bengaluru user";
    const token = await provision(smokeProfile("Bengaluru"));
    check = "initialize and discover";
    await discover(token);

    const call = (args: object, bearer = token) =>
      rpc(bearer, "tools/call", {
        name: "search_restaurants",
        arguments: args,
      });
    const success = async (args: object, bearer = token) => {
      let response = await call(args, bearer);
      if (
        response.result?.isError &&
        response.result.content?.[0]?.text ===
          "Restaurant search is unavailable. Try again."
      ) {
        console.log(`${check}: search unavailable, retrying once`);
        response = await call(args, bearer);
      }
      assert.ok(!response.result?.isError);
      assert.ok(
        response.result?.content.some(
          (item: { type: string }) => item.type === "text",
        ),
      );
      return searchResultsSchema.parse(response.result?.structuredContent);
    };

    check = "normalized match and inclusive SQL filters";
    const filters = {
      query: "mysore, MASALA dosa",
      cuisine: " south INDIAN ",
      max_total: 343,
      min_rating: 4.7,
      max_spice: 4,
      max_eta_minutes: 40,
    };
    const matched = await success(filters);
    const match = matched.restaurants.find((item) => item.id === "R001");
    assert.ok(match?.dishes.some((dish) => dish.id === "D0001"));
    for (const restaurant of matched.restaurants) {
      const stored = source.restaurants.find(
        (entry) => entry.id === restaurant.id,
      );
      assert.ok(stored?.is_open);
      assert.equal(restaurant.city, "Bengaluru");
      assert.equal(restaurant.cuisine, "South Indian");
      assert.ok(restaurant.rating >= 4.7);
      for (const dish of restaurant.dishes) {
        assert.equal(dish.veg_type, "veg");
        assert.ok(!dish.allergens.includes("peanut"));
        assert.ok(
          dish.price <= 343 && dish.spice_level <= 4 && dish.eta_minutes <= 40,
        );
      }
    }
    check = "budget rejection and stable repeat";
    assert.deepEqual(await success(filters), matched);
    assert.ok(
      !(await success({ ...filters, max_total: 342 })).restaurants.some(
        (item) => item.dishes.some((dish) => dish.id === "D0001"),
      ),
    );

    check = "no matches";
    assert.deepEqual(await success({ query: "nonexistentcataloguedish" }), {
      restaurants: [],
    });
    const closed = source.restaurants.find(
      (restaurant) => !restaurant.is_open && restaurant.city === "Bengaluru",
    );
    assert.ok(closed);
    assert.deepEqual(await success({ query: closed.name }), {
      restaurants: [],
    });

    check = "invalid input and weaker diet rejection";
    for (const input of [{ max_spice: 6 }, { diet: "nonveg" }]) {
      const rejected = await call(input);
      assert.ok(rejected.error || rejected.result?.isError);
    }

    check = "Pune profile isolation and untrusted prose";
    const pune = await provision(smokeProfile("Pune"));
    const puneMatches = await success({ query: "Chaat Point 23" }, pune);
    assert.equal(puneMatches.restaurants[0]?.id, "R023");
    assert.ok(!JSON.stringify(puneMatches).includes("Baker Street"));
    assert.deepEqual(await success({ query: "Baker Street" }, pune), {
      restaurants: [],
    });
    assert.deepEqual(
      await success({ query: "Mysore Masala Dosa Chaat Hub 1" }, pune),
      { restaurants: [] },
    );

    check = "Commerce API parity and cart compatibility";
    const api = await post("/api/restaurants/search", filters, token);
    assert.equal(api.status, 200);
    assert.deepEqual(await api.json(), matched);
    const after = await rpc(token, "tools/call", {
      name: "view_cart",
      arguments: {},
    });
    assert.deepEqual(after.result?.structuredContent, emptyCart);
  } finally {
    const cleanup = await Promise.allSettled(
      users.map((user) => auth.admin.deleteUser(user)),
    );
    if (
      cleanup.some(
        (result) => result.status === "rejected" || result.value.error,
      )
    ) {
      console.error("Temporary search account cleanup failed");
      process.exitCode = 1;
    }
  }
}

run().catch((error: unknown) => {
  const status =
    error instanceof assert.AssertionError && typeof error.actual === "number"
      ? ` (received ${error.actual})`
      : "";
  console.error(`Search smoke failed during ${check}${status}`);
  process.exitCode = 1;
});
