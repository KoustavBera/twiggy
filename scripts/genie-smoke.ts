import { setTimeout as delay } from "node:timers/promises";
import { menuResultsSchema } from "../backend/contracts/menu";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { parseGate1BackendEnv } from "../backend/config/env";
import { evalTokenResponseSchema } from "../backend/contracts/gate1";
import { searchResultsSchema } from "../backend/contracts/search";
import { resolveGenieMcpUrl } from "../backend/genie/chat-input";
import { connectGenieMcp, genieToolSchemas } from "../backend/genie/mcp";

import conversations from "../evals/datasets/recommendations.json";
import type { SearchArguments } from "../backend/contracts/search";
const recommendations = process.argv.includes("--recommendations");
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

type History = { role: string; parts: { type: string; text: string }[] }[];
async function chat(token: string, prompt: string, history: History = []) {
  history.push({ role: "user", parts: [{ type: "text", text: prompt }] });
  const response = await jsonPost(chatUrl, { messages: history }, token);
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
  const start = performance.now();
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
  assert.ok(
    !events.some(
      (event) => event.type === "error" || event.type === "tool-output-error",
    ),
  );
  const deltas = events.filter((event) => event.type === "text-delta");
  assert.ok(deltas.length > 0);
  console.log(
    `${stage}: ${deltas.length} text deltas, first chunk ${firstChunkMs} ms, ${Buffer.byteLength(raw)} bytes`,
  );
  const text = deltas.map((event) => event.delta).join("");
  history.push({ role: "assistant", parts: [{ type: "text", text }] });
  return { events, text };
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
      }
      const direct = searchResultsSchema.parse(
        await tools.search_restaurants.execute({
          query: "Mysore Masala Dosa",
          max_total: 343,
        }),
      );
      assert.ok(
        direct.restaurants.some((restaurant) =>
          restaurant.dishes.some((dish) => dish.name === "Mysore Masala Dosa"),
        ),
      );
      console.log(
        "MCP exposes all three read tools and returns a real Mysore Masala Dosa match.",
      );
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
      for (const [index, conversation] of conversations.entries()) {
        const history: History = [];
        for (const [turn, pair] of conversation.entries()) {
          const [prompt, expected] = pair as [string, SearchArguments | null];
          stage = "conversation " + (index + 1) + " turn " + (turn + 1);
          await delay(Math.max(0, nextTurn - Date.now()));
          nextTurn = Date.now() + 42000;
          const { events, text } = await chat(token, prompt, history);
          const calls = events.filter((e) => e.type === "tool-input-available");
          const search = calls.at(-1);
          console.log(prompt, search?.input, text.slice(0, 140));
          try {
            if (!expected) {
              assert.equal(calls.length, 0);
              continue;
            }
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
      assert.equal(failures, 0);
      console.log("Multi-turn recommendations passed");
      return;
    }
    stage = "grounded Groq search";
    const search = await chat(
      token,
      "Search for Mysore Masala Dosa in Bengaluru for at most ₹343 per serving. Tell me a matching dish, its restaurant and price.",
    );
    const searchIds = new Set(
      search.events
        .filter(
          (event) =>
            event.type === "tool-input-available" &&
            event.toolName === "search_restaurants",
        )
        .map((event) => event.toolCallId),
    );
    assert.ok(searchIds.size > 0);
    const toolRecords = search.events
      .filter(
        (event) =>
          event.type === "tool-output-available" &&
          searchIds.has(event.toolCallId),
      )
      .map((event) => searchResultsSchema.parse(event.output));
    assert.ok(toolRecords.length > 0);
    assert.ok(
      toolRecords.some((record) =>
        record.restaurants.some(
          (restaurant) =>
            search.text.toLowerCase().includes(restaurant.name.toLowerCase()) &&
            restaurant.dishes.some(
              (dish) =>
                dish.name.includes("Mysore Masala Dosa") &&
                search.text.toLowerCase().includes("mysore masala dosa") &&
                new RegExp(`\\b${dish.price}\\b`).test(search.text) &&
                dish.veg_type === "veg" &&
                !dish.allergens.includes("peanut") &&
                dish.price <= 343,
            ),
        ),
      ),
    );
    console.log(
      "Genie's recommendation name, restaurant and price match a recorded eligible MCP result.",
    );

    stage = "single clarification";
    const clarification = await chat(token, "Something nice");
    assert.equal((clarification.text.match(/\?/g) ?? []).length, 1);
    assert.ok(
      !clarification.events.some(
        (event) =>
          event.type === "tool-input-available" ||
          event.type === "tool-output-available",
      ),
    );
    console.log("Genie asked one clarifying question with zero tool calls.");
  } finally {
    const { error } = await auth.admin.deleteUser(userId);
    assert.ok(!error, "Temporary eval user cleanup");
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
