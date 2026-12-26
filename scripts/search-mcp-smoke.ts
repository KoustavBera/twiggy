import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { parseGate1BackendEnv } from "../backend/config/env";
import { evalTokenResponseSchema, emptyCart } from "../backend/contracts/gate1";
import { searchResultsSchema } from "../backend/contracts/search";
import { captureSqlBaseline } from "./search-baseline";
import { loadCatalogue } from "../backend/db/catalogue";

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

  async function discover(token: string) {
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
      (entry: { name: string }) => entry.name === "search_restaurants",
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

      for (const scenario of cases) {
        check = `hybrid ${scenario.route} routing`;
        const request = {
          name: "search_restaurants",
          arguments: scenario.input,
        };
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
        assert.deepEqual(response.result._meta?.["twiggy/retrieval"], {
          route: scenario.route,
          source: scenario.source,
        });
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
        "MCP hybrid checks passed with local MiniLM and no outbound model fetches.",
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
