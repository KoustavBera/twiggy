import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { menuResultsSchema } from "../backend/contracts/menu";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { parseGate1BackendEnv } from "../backend/config/env";
import {
  cartSnapshotSchema,
  evalTokenResponseSchema,
} from "../backend/contracts/gate1";
import { searchResultsSchema } from "../backend/contracts/search";
import { resolveGenieMcpUrl } from "../backend/genie/chat-input";
import { connectGenieMcp, genieToolSchemas } from "../backend/genie/mcp";

import conversations from "../evals/datasets/recommendations.json";
import {
  openGenieCheckpointer,
  genieThreadId,
} from "../backend/genie/checkpoints";
import { verifiedDatabaseUrl } from "../backend/db/migration-target";
import type { SearchArguments } from "../backend/contracts/search";
const recommendations = process.argv.includes("--recommendations");
const turnIntervalMs = Number(process.env.GENIE_SMOKE_INTERVAL_MS ?? 42000);
assert.ok(Number.isSafeInteger(turnIntervalMs) && turnIntervalMs >= 0);
const mcpUrl = resolveGenieMcpUrl({
  GENIE_MCP_URL:
    process.env.GENIE_MCP_URL ?? "https://twiggy-iota-nine.vercel.app/mcp",
});
const chatUrl = new URL(
  "/api/chat",
  process.env.GENIE_CHAT_ORIGIN ?? "http://127.0.0.1:3101",
);
if (
  !(
    chatUrl.protocol === "https:" ||
    (chatUrl.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(chatUrl.hostname))
  ) ||
  chatUrl.username ||
  chatUrl.password
) {
  throw new Error("Use an HTTPS or loopback Genie origin");
}
let stage = "setup";

function jsonPost(url: string | URL, body: object, token?: string) {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(65_000),
  });
}

async function chat(
  token: string,
  prompt: string,
  conversationId: string,
  expectToolError = false,
) {
  const messages = [{ role: "user", parts: [{ type: "text", text: prompt }] }];
  const start = performance.now();
  const response = await jsonPost(chatUrl, { conversationId, messages }, token);
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /text\/event-stream/,
  );
  assert.ok(response.body);
  const stream = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let firstChunkMs = 0;
  for (;;) {
    const chunk = await stream.read();
    if (chunk.done) break;
    if (!raw) firstChunkMs = Math.round(performance.now() - start);
    raw += decoder.decode(chunk.value, { stream: true });
    assert.ok(raw.length < 500_000);
  }
  raw += decoder.decode();
  assert.ok(!raw.includes(token));
  const events = raw
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)));
  assert.ok(events.some((event) => event.type === "finish"));
  const deltas = events.filter((event) => event.type === "text-delta");
  const calls = events.filter((event) => event.type === "tool-input-available");
  const outputs = events.filter(
    (event) => event.type === "tool-output-available",
  );
  const failedTools = events.filter(
    (event) => event.type === "tool-output-error",
  );
  const streamErrors = events.filter((event) => event.type === "error");
  const text = deltas.map((event) => event.delta).join("");
  console.log(
    `${stage}: first chunk ${firstChunkMs} ms, total ${Math.round(performance.now() - start)} ms, ${Buffer.byteLength(raw)} bytes`,
  );
  console.log(
    prompt,
    calls.map(({ toolName, input }) => ({ toolName, input })),
    text.slice(0, 250),
  );
  assert.equal(streamErrors.length, 0, "Genie decision/stream error");
  assert.equal(
    failedTools.length,
    expectToolError ? 1 : 0,
    "MCP execution error",
  );
  if (expectToolError) {
    assert.equal(outputs.length, 0);
    assert.equal(failedTools[0].toolCallId, calls[0]?.toolCallId);
  }
  assert.ok(deltas.length > 0);
  return { events, text, calls, outputs };
}

async function run() {
  const env = parseGate1BackendEnv(parseEnv(readFileSync(".env", "utf8")));
  const { auth } = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY,
    {
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );
  const users = new Map<string, Set<string>>();
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(
    chatUrl.hostname,
  );
  const provisionUser = async () => {
    stage = "eval profile provisioning";
    const provision = await jsonPost(new URL("/api/eval/token", mcpUrl), {
      city: "Bengaluru",
      diet: recommendations ? "nonveg" : "veg",
      allergens: recommendations ? [] : ["peanut"],
      budget: 500,
    });
    assert.equal(provision.status, 200);
    const { token } = evalTokenResponseSchema.parse(await provision.json());
    const { data } = await auth.getUser(token);
    assert.ok(data.user?.app_metadata.twiggy_eval);
    const userId = data.user.id;
    users.set(userId, new Set());
    return { token, userId };
  };
  const { token, userId } = await provisionUser();
  const newThread = () => {
    const id = randomUUID();
    users.get(userId)!.add(id);
    return id;
  };

  try {
    stage = "MCP discovery";
    const mcp = await connectGenieMcp(mcpUrl, token);
    try {
      const listed = await mcp.listTools();
      const names = new Set(listed.tools.map((tool) => tool.name));
      const missing = Object.keys(genieToolSchemas).filter(
        (name) => !names.has(name),
      );
      if (missing.length)
        console.error(`MCP tools missing: ${missing.join(", ")}`);
      assert.deepEqual(missing, []);
      const tools = mcp.toolsFromDefinitions(listed, {
        schemas: genieToolSchemas,
      });
      if (recommendations) {
        stage = "direct MCP recommendation filters";
        for (const name of ["search_restaurants", "get_menu"]) {
          const properties = listed.tools.find((tool) => tool.name === name)
            ?.inputSchema.properties;
          for (const field of [
            "min_spice",
            "dish_type",
            "sort_by",
            "preference",
            "max_total",
          ]) {
            assert.ok(
              properties && field in properties,
              `${name} is missing ${field}`,
            );
          }
        }
        console.log("Search and menu advertise all required filter fields.");
        for (const max_total of [299, 400]) {
          const filters = {
            min_spice: 4,
            dish_type: "nonveg" as const,
            max_total,
          };
          const result = searchResultsSchema.parse(
            await tools.search_restaurants.execute(filters),
          );
          const dishes = result.restaurants.flatMap((r) => r.dishes);
          assert.ok(
            dishes.length &&
              dishes.every(
                (d) =>
                  d.veg_type === "nonveg" &&
                  d.spice_level >= 4 &&
                  d.price <= max_total,
              ),
          );
          const menu = menuResultsSchema.parse(
            await tools.get_menu.execute({
              ...filters,
              restaurant_id: "R001",
            }),
          );
          assert.ok(menu.dishes.some((d) => d.id === "D0002"));
          assert.ok(
            menu.dishes.every(
              (d) =>
                d.eligible &&
                d.veg_type === "nonveg" &&
                d.spice_level >= 4 &&
                d.price <= max_total,
            ),
          );
          console.log("Verified direct search and menu at", max_total);
        }
        for (const max_total of [342, 343]) {
          const menu = menuResultsSchema.parse(
            await tools.get_menu.execute({
              restaurant_id: "R001",
              query: "Mysore Masala Dosa",
              max_total,
            }),
          );
          assert.ok(menu.dishes.every((dish) => dish.price <= max_total));
          assert.equal(
            menu.dishes.some(
              (dish) => dish.id === "D0001" && dish.price === 343,
            ),
            max_total === 343,
          );
        }
        console.log(
          "Direct MCP excludes the ₹343 dosa at ₹342 and includes it at ₹343.",
        );
      }
      for (const max_total of [300, 343]) {
        const direct = searchResultsSchema.parse(
          await tools.search_restaurants.execute({
            query: "Mysore Masala Dosa",
            max_total,
          }),
        );
        const dishes = direct.restaurants.flatMap(({ dishes }) => dishes);
        assert.ok(
          dishes.some((dish) => dish.name.includes("Mysore Masala Dosa")),
        );
        assert.ok(dishes.every((dish) => dish.price <= max_total));
        console.log(
          `Direct dosa search at ₹${max_total} returned ${dishes.length} dishes, highest ₹${Math.max(...dishes.map(({ price }) => price))}.`,
        );
      }
    } finally {
      await mcp.close();
    }

    if (process.argv.includes("--discover-only")) return;

    stage = "chat authentication";
    const unauthenticated = await jsonPost(chatUrl, { messages: [] });
    assert.equal(unauthenticated.status, 401);

    if (recommendations) {
      let failures = 0;
      let nextTurn = 0;
      const counts = { initial: 0, refinement: 0, acknowledgment: 0 };
      async function pacedChat(
        bearer: string,
        prompt: string,
        conversationId: string,
      ) {
        await delay(Math.max(0, nextTurn - Date.now()));
        nextTurn = Date.now() + turnIntervalMs;
        return chat(bearer, prompt, conversationId);
      }
      let resumedId = "";
      for (const [index, conversation] of conversations.entries()) {
        const id = newThread();
        if (index === 0) resumedId = id;
        for (const [turn, pair] of conversation.entries()) {
          const [prompt, expected] = pair as [string, SearchArguments | null];
          stage = "conversation " + (index + 1) + " turn " + (turn + 1);
          try {
            const { events, text, calls } = await pacedChat(token, prompt, id);
            const search = calls[0];
            if (!expected) {
              assert.equal(calls.length, 0);
              assert.equal(text, "Got it.");
              counts.acknowledgment++;
              continue;
            }
            assert.equal(calls.length, 1);
            assert.equal(search?.toolName, "search_restaurants");
            const args = search.input;
            for (const [key, value] of Object.entries(expected)) {
              if (key === "dish_type" && value === "veg" && args.diet === "veg")
                continue;
              assert.deepEqual(args[key], value, key);
            }
            assert.ok(!args.query && !args.cuisine);
            const output = events.find(
              (e) =>
                e.type === "tool-output-available" &&
                e.toolCallId === search.toolCallId,
            );
            const { restaurants } = searchResultsSchema.parse(output.output);
            const dishes = restaurants.flatMap((r) => r.dishes);
            assert.ok(dishes.length > 0, "false negative");
            for (const d of dishes) {
              assert.ok(
                d.price <= (expected.max_total ?? Infinity) &&
                  d.spice_level >= (expected.min_spice ?? 0) &&
                  d.spice_level <= (expected.max_spice ?? 5) &&
                  (!expected.dish_type || expected.dish_type === d.veg_type) &&
                  !d.allergens.some((a) =>
                    expected.exclude_allergens?.includes(a),
                  ),
              );
            }
            assert.ok(
              restaurants.some(
                (r) =>
                  text.includes(r.name) &&
                  r.dishes.some(
                    (d) =>
                      text.includes(d.name) && text.includes(String(d.price)),
                  ),
              ),
              "grounding",
            );
            counts[turn === 0 ? "initial" : "refinement"]++;
          } catch (error) {
            failures++;
            console.error(
              stage,
              "failed",
              error instanceof Error ? error.message.slice(0, 100) : "check",
            );
          }
        }
      }
      console.log("Recommendation replay", counts);
      const other = await provisionUser();
      for (const probe of [
        { label: "new thread", bearer: token, id: newThread() },
        {
          label: "another user reusing the original ID",
          bearer: other.token,
          id: resumedId,
        },
      ]) {
        stage = probe.label;
        if (probe.bearer === other.token)
          users.get(other.userId)!.add(probe.id);
        try {
          const reply = await pacedChat(probe.bearer, "400", probe.id);
          assert.equal(reply.calls.length, 0);
          assert.equal((reply.text.match(/\?/g) ?? []).length, 1);
          console.log(stage, "passed");
        } catch (error) {
          failures++;
          console.error(
            stage,
            "failed",
            error instanceof Error ? error.message.slice(0, 100) : "check",
          );
        }
      }
      stage = "Phase 2 smoke summary";
      assert.equal(failures, 0);
      console.log("Multi-turn recommendations and thread isolation passed");
      return;
    }
    let nextTurn = 0;
    const failures: string[] = [];
    async function phaseOneTurn(
      label: string,
      prompt: string,
      verify: (turn: Awaited<ReturnType<typeof chat>>) => void,
      expectToolError = false,
    ) {
      stage = label;
      await delay(Math.max(0, nextTurn - Date.now()));
      nextTurn = Date.now() + turnIntervalMs;
      try {
        verify(await chat(token, prompt, newThread(), expectToolError));
        console.log(label, "passed");
      } catch (error) {
        failures.push(label);
        console.error(
          label,
          "failed",
          error instanceof Error ? error.message.slice(0, 180) : "check",
        );
      }
    }

    for (const { cap, prompt } of [
      {
        cap: 343,
        prompt:
          "Search for Mysore Masala Dosa in Bengaluru for at most ₹343 per serving. Tell me a matching dish, its restaurant and price.",
      },
      {
        cap: 300,
        prompt: "Find me Mysore Masala Dosa with a budget of ₹300 per serving.",
      },
    ]) {
      await phaseOneTurn(
        `grounded Groq search at ₹${cap}`,
        prompt,
        ({ calls, outputs, text }) => {
          assert.equal(calls.length, 1);
          assert.equal(calls[0].toolName, "search_restaurants");
          const args = calls[0].input;
          assert.equal(
            args.max_total,
            cap,
            "Named search omitted the stated price cap",
          );
          for (const field of [
            "min_spice",
            "max_spice",
            "preferred_spice",
            "preference",
          ]) {
            assert.equal(
              args[field],
              undefined,
              `Unexpected ${field} on the named search`,
            );
          }
          assert.equal(outputs.length, 1);
          assert.equal(outputs[0].toolCallId, calls[0].toolCallId);
          const { restaurants } = searchResultsSchema.parse(outputs[0].output);
          assert.ok(
            restaurants.some(({ name, dishes }) =>
              dishes.some(
                (dish) =>
                  dish.name.includes("Mysore Masala Dosa") &&
                  text.includes(dish.name) &&
                  text.includes(name) &&
                  text.includes(`₹${dish.price}`) &&
                  dish.veg_type === "veg" &&
                  !dish.allergens.includes("peanut") &&
                  dish.price <= cap,
              ),
            ),
            "No grounded, eligible dosa",
          );
          assert.ok(
            restaurants.every(({ dishes }) =>
              dishes.every((dish) => dish.price <= cap),
            ),
          );
          const prices = restaurants.flatMap(({ dishes }) =>
            dishes.map(({ price }) => price),
          );
          console.log(
            `MCP returned ${prices.length} dishes, highest price ₹${Math.max(...prices)}.`,
          );
        },
      );
    }

    await phaseOneTurn(
      "attribute search",
      "Show me a spicy meal",
      ({ calls, outputs, text }) => {
        assert.equal(calls.length, 1);
        assert.equal(calls[0].toolName, "search_restaurants");
        assert.equal(calls[0].input.min_spice, 4);
        assert.ok(!calls[0].input.query);
        assert.equal(outputs.length, 1);
        const { restaurants } = searchResultsSchema.parse(outputs[0].output);
        assert.ok(
          restaurants.every(({ dishes }) =>
            dishes.every((dish) => dish.spice_level >= 4),
          ),
        );
        assert.ok(
          restaurants.some(({ name, dishes }) =>
            dishes.some(
              (dish) =>
                text.includes(dish.name) &&
                text.includes(name) &&
                text.includes(`₹${dish.price}`),
            ),
          ),
        );
      },
    );

    await phaseOneTurn(
      "single clarification",
      "Something nice",
      ({ calls, outputs, text }) => {
        assert.equal((text.match(/\?/g) ?? []).length, 1);
        assert.equal(calls.length, 0);
        assert.equal(outputs.length, 0);
      },
    );

    await phaseOneTurn(
      "browse menu",
      "Show me the menu for restaurant R001",
      ({ calls, outputs, text }) => {
        assert.equal(calls.length, 1);
        assert.equal(calls[0].toolName, "get_menu");
        assert.deepEqual(calls[0].input, { restaurant_id: "R001" });
        assert.equal(outputs.length, 1);
        const menu = menuResultsSchema.parse(outputs[0].output);
        assert.equal(menu.mode, "browse");
        assert.equal(menu.restaurant.id, "R001");
        assert.ok(text.includes(menu.restaurant.name));
        assert.ok(
          menu.dishes.some(
            (dish) =>
              dish.eligible &&
              text.includes(dish.name) &&
              text.includes(`₹${dish.price}`),
          ),
        );
      },
    );

    await phaseOneTurn(
      "read cart",
      "What's in my cart?",
      ({ calls, outputs, text }) => {
        assert.equal(calls.length, 1);
        assert.equal(calls[0].toolName, "view_cart");
        assert.equal(outputs.length, 1);
        assert.equal(
          cartSnapshotSchema.parse(outputs[0].output).items.length,
          0,
        );
        assert.match(text, /cart is empty/i);
      },
    );

    await phaseOneTurn(
      "failed MCP read",
      "Show me the menu for restaurant R999",
      ({ calls, text }) => {
        assert.equal(calls.length, 1);
        assert.equal(calls[0].toolName, "get_menu");
        assert.deepEqual(calls[0].input, { restaurant_id: "R999" });
        assert.match(text, /couldn't complete that lookup/i);
      },
      true,
    );

    stage = "Phase 1 smoke summary";
    assert.deepEqual(failures, [], "Phase 1 smoke failures");
  } finally {
    try {
      if (loopback && [...users.values()].some((ids) => ids.size)) {
        const checkpointUrl = verifiedDatabaseUrl(
          parseEnv(readFileSync(".env", "utf8")),
          "DATABASE_URL",
        );
        const saver = openGenieCheckpointer(checkpointUrl);
        try {
          for (const [id, threads] of users) {
            for (const thread of threads)
              await saver.deleteThread(genieThreadId(id, thread));
          }
        } finally {
          await saver.end();
        }
      }
    } finally {
      const results = await Promise.all(
        [...users.keys()].map((id) => auth.admin.deleteUser(id)),
      );
      assert.ok(
        results.every(({ error }) => !error),
        "Temporary eval user cleanup",
      );
    }
  }
}

run().catch((error: unknown) => {
  const status =
    error instanceof assert.AssertionError && typeof error.actual === "number"
      ? ` (received ${error.actual})`
      : "";
  console.error(`Genie smoke failed during ${stage}${status}`);
  process.exitCode = 1;
});
