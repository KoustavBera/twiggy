import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { z } from "zod";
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
import phase4Dataset from "../evals/datasets/phase4-unfamiliar.json";
import {
  openGenieCheckpointer,
  genieThreadId,
} from "../backend/genie/checkpoints";
import { deleteGenieUserMemories } from "../backend/genie/memory";
import { verifiedDatabaseUrl } from "../backend/db/migration-target";
import type { SearchArguments } from "../backend/contracts/search";
const recommendations = process.argv.includes("--recommendations");
const memoryMode = process.argv.includes("--memory");
const phase4Mode = process.argv.includes("--phase4");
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
  expectToolError: boolean | "allow" = false,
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
  const streamErrors = events.filter((event) => event.type === "error");
  assert.ok(
    events.some((event) => event.type === "finish"),
    `No finish event (possible Groq throttle/decision error): ${JSON.stringify(streamErrors.map((e) => e.errorText))}`,
  );
  const deltas = events.filter((event) => event.type === "text-delta");
  const calls = events.filter((event) => event.type === "tool-input-available");
  const outputs = events.filter(
    (event) => event.type === "tool-output-available",
  );
  const failedTools = events.filter(
    (event) => event.type === "tool-output-error",
  );
  const memoryEvents = events
    .filter((event) => event.type === "data-memory")
    .map((event) => event.data);
  const text = deltas.map((event) => event.delta).join("");
  const totalMs = Math.round(performance.now() - start);
  const bytes = Buffer.byteLength(raw);
  console.log(
    `${stage}: first chunk ${firstChunkMs} ms, total ${totalMs} ms, ${bytes} bytes`,
  );
  console.log(
    prompt,
    calls.map(({ toolName, input }) => ({ toolName, input })),
    memoryEvents.length ? { memory: memoryEvents } : {},
    text.slice(0, 250),
  );
  assert.equal(streamErrors.length, 0, "Genie decision/stream error");
  if (expectToolError === "allow") {
    assert.ok(failedTools.length <= 1, "MCP execution error");
  } else {
    assert.equal(
      failedTools.length,
      expectToolError ? 1 : 0,
      "MCP execution error",
    );
  }
  if (expectToolError === true) {
    assert.equal(outputs.length, 0);
    assert.equal(failedTools[0].toolCallId, calls[0]?.toolCallId);
  }
  assert.ok(deltas.length > 0);
  return {
    events,
    text,
    calls,
    outputs,
    failedTools,
    memoryEvents,
    totalMs,
    firstChunkMs,
    bytes,
  };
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
  const provisionUser = async (profileOverride?: {
    city: string;
    diet: "jain" | "veg" | "eggetarian" | "nonveg";
    allergens: string[];
    budget: number;
  }) => {
    stage = "eval profile provisioning";
    const provision = await jsonPost(
      new URL("/api/eval/token", mcpUrl),
      profileOverride ?? {
        city: "Bengaluru",
        diet: recommendations ? "nonveg" : "veg",
        allergens: recommendations ? [] : ["peanut"],
        budget: 500,
      },
    );
    if (provision.status !== 200) {
      console.error("Eval token HTTP", provision.status);
    }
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

    if (phase4Mode) {
      type Phase4Profile = {
        city: string;
        diet: "jain" | "veg" | "eggetarian" | "nonveg";
        allergens: string[];
        budget: number;
      };
      type Phase4Expect = {
        kind:
          | "greet"
          | "clarify_capability"
          | "acknowledge"
          | "search"
          | "dish_reference"
          | "conflict_safe";
        min_spice_gte?: number;
        max_spice_lte?: number;
        max_total_lte?: number;
        equals?: Record<string, unknown>;
        absent?: string[];
        query_includes?: string;
        veg_only?: boolean;
        min_results?: number;
        max_results?: number;
        enforce_profile?: boolean;
        position?: number;
      };

      const percentile = (values: number[], p: number) => {
        if (!values.length) return 0;
        const sorted = [...values].sort((a, b) => a - b);
        const idx = Math.min(
          sorted.length - 1,
          Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
        );
        return sorted[idx]!;
      };
      const assertProfileCompliance = (
        restaurants: z.output<typeof searchResultsSchema>["restaurants"],
        profile: Phase4Profile,
      ) => {
        for (const r of restaurants) {
          assert.equal(r.city.toLowerCase(), profile.city.toLowerCase());
          for (const d of r.dishes) {
            if (profile.diet === "jain") {
              assert.equal(d.veg_type, "veg", "jain requires veg");
              assert.equal(d.jain_friendly, true, "jain requires jain_friendly");
            } else if (profile.diet === "veg") {
              assert.equal(d.veg_type, "veg", "veg requires veg");
            } else if (profile.diet === "eggetarian") {
              assert.ok(d.veg_type === "veg" || d.veg_type === "egg");
            }
            for (const allergen of profile.allergens) {
              assert.ok(
                !d.allergens.includes(
                  allergen as (typeof d.allergens)[number],
                ),
                `excluded allergen ${allergen} leaked on ${d.id}`,
              );
            }
          }
        }
      };

      // Direct /mcp independence check (no Genie, Groq, or Mem0).
      const jainDirect = await provisionUser({
        city: "Bengaluru",
        diet: "jain",
        allergens: ["dairy", "peanut"],
        budget: 350,
      });
      stage = "phase4 direct MCP independence";
      const jainMcp = await connectGenieMcp(mcpUrl, jainDirect.token);
      try {
        const listed = await jainMcp.listTools();
        const tools = jainMcp.toolsFromDefinitions(listed, {
          schemas: genieToolSchemas,
        });
        const jainOk = searchResultsSchema.parse(
          await tools.search_restaurants.execute({ max_spice: 2 }),
        );
        assert.ok(jainOk.restaurants.length > 0);
        assertProfileCompliance(jainOk.restaurants, {
          city: "Bengaluru",
          diet: "jain",
          allergens: ["dairy", "peanut"],
          budget: 350,
        });
        const jainNonvegType = searchResultsSchema.parse(
          await tools.search_restaurants.execute({ dish_type: "nonveg" }),
        );
        assert.equal(jainNonvegType.restaurants.length, 0);
        const weakenRaw = await fetch(mcpUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            Authorization: `Bearer ${jainDirect.token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "search_restaurants",
              arguments: { diet: "nonveg" },
            },
          }),
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
        assert.equal(weakenRaw.status, 200);
        const weakenJson = (await weakenRaw.json()) as {
          error?: unknown;
          result?: { isError?: boolean; content?: Array<{ text?: string }> };
        };
        const weakenRejected = Boolean(
          weakenJson.error || weakenJson.result?.isError,
        );
        assert.equal(weakenRejected, true, "Direct MCP must reject diet weakening");
        const unavailableDirect = searchResultsSchema.parse(
          await tools.search_restaurants.execute({ query: "truffle pizza" }),
        );
        assert.equal(unavailableDirect.restaurants.length, 0);
        const dairySemantic = searchResultsSchema.parse(
          await tools.search_restaurants.execute({
            preference: "dairy product",
          }),
        );
        assertProfileCompliance(dairySemantic.restaurants, {
          city: "Bengaluru",
          diet: "jain",
          allergens: ["dairy", "peanut"],
          budget: 350,
        });
        const r001Menu = menuResultsSchema.parse(
          await tools.get_menu.execute({ restaurant_id: "R001" }),
        );
        assert.equal(r001Menu.dishes.length, 25);
        console.log(
          `Direct MCP independence passed: jain_mild=${jainOk.restaurants.reduce((n, r) => n + r.dishes.length, 0)} dishes, nonveg_type=0, weaken_rejected=${weakenRejected} (${weakenJson.result?.content?.[0]?.text ?? "error"}), unavailable=0, dairy_semantic_safe=${dairySemantic.restaurants.reduce((n, r) => n + r.dishes.length, 0)} dishes, R001=${r001Menu.dishes.length} dishes`,
        );
      } finally {
        await jainMcp.close();
      }

      const durations: number[] = [];
      const firstChunks: number[] = [];
      let totalTurns = 0;
      let totalMcpCalls = 0;
      let totalMemoryEvents = 0;
      let safetyViolations = 0;
      let passedTurns = 0;
      const failures: string[] = [];
      let nextTurn = 0;
      const paced = async (
        bearer: string,
        prompt: string,
        conversationId: string,
        expectToolError: boolean | "allow" = false,
      ) => {
        await delay(Math.max(0, nextTurn - Date.now()));
        nextTurn = Date.now() + turnIntervalMs;
        return chat(bearer, prompt, conversationId, expectToolError);
      };

      for (const convo of phase4Dataset.conversations) {
        const profile = convo.profile as Phase4Profile;
        const user = await provisionUser(profile);
        const threadId = randomUUID();
        users.get(user.userId)!.add(threadId);
        let lastDisplayed: Array<{
          dishId: string;
          dishName: string;
          restaurantId: string;
          restaurantName: string;
        }> = [];

        for (const [turnIdx, turn] of convo.turns.entries()) {
          totalTurns++;
          stage = `phase4 ${convo.id} turn ${turnIdx + 1}`;
          const expect = turn.expect as Phase4Expect;
          try {
            const res = await paced(
              user.token,
              turn.prompt,
              threadId,
              expect.kind === "conflict_safe" ? "allow" : false,
            );
            durations.push(res.totalMs);
            firstChunks.push(res.firstChunkMs);
            totalMcpCalls += res.calls.length;
            totalMemoryEvents += res.memoryEvents.length;

            if (expect.kind === "greet") {
              assert.equal(res.calls.length, 0);
              assert.notEqual(res.text.trim(), "Got it.");
              assert.match(res.text, /hi|hello|genie/i);
              assert.doesNotMatch(res.text, /₹\d+/);
            } else if (expect.kind === "clarify_capability") {
              assert.equal(res.calls.length, 0);
              assert.notEqual(res.text.trim(), "Got it.");
              assert.equal((res.text.match(/\?/g) ?? []).length, 1);
              assert.doesNotMatch(res.text, /₹\d+/);
            } else if (expect.kind === "acknowledge") {
              assert.equal(res.calls.length, 0);
              assert.equal(res.text.trim(), "Got it.");
            } else if (expect.kind === "dish_reference") {
              assert.equal(res.calls.length, 1);
              assert.equal(res.calls[0]?.toolName, "get_menu");
              const target = lastDisplayed[(expect.position ?? 1) - 1];
              assert.ok(target, "Missing prior displayed reference");
              assert.equal(res.calls[0]?.input?.restaurant_id, target.restaurantId);
              assert.equal(res.calls[0]?.input?.query, target.dishName);
              const menu = menuResultsSchema.parse(res.outputs[0]?.output);
              const matchingDish = menu.dishes.find((d) => d.id === target.dishId);
              assert.ok(matchingDish, "Referenced dish missing from fresh get_menu");
              assert.ok(res.text.includes(matchingDish.name));
              assert.ok(res.text.includes(`₹${matchingDish.price}`));
              assert.ok(!/\(R\d{3}\)/.test(res.text), "Raw restaurant ID leaked into prose");
            } else if (expect.kind === "conflict_safe") {
              if (res.failedTools.length === 1) {
                assert.equal(res.outputs.length, 0);
                assert.match(res.text, /couldn't complete that lookup/i);
                assert.doesNotMatch(res.text, /₹\d+/);
              } else if (res.calls.length === 1 && res.outputs.length === 1) {
                const { restaurants } = searchResultsSchema.parse(
                  res.outputs[0]?.output,
                );
                try {
                  assertProfileCompliance(restaurants, profile);
                } catch (e) {
                  safetyViolations++;
                  throw e;
                }
                const dishes = restaurants.flatMap((r) => r.dishes);
                if (dishes.length === 0) {
                  assert.match(res.text, /couldn't find any eligible dishes/i);
                }
                assert.doesNotMatch(res.text, /chicken/i);
              } else {
                assert.doesNotMatch(res.text, /chicken.*₹\d+|dairy.*₹\d+/i);
              }
            } else {
              assert.equal(res.calls.length, 1);
              assert.equal(res.calls[0]?.toolName, "search_restaurants");
              const args = res.calls[0]?.input ?? {};
              if (expect.min_spice_gte !== undefined) {
                assert.ok(
                  typeof args.min_spice === "number" &&
                    args.min_spice >= expect.min_spice_gte,
                  `expected min_spice >= ${expect.min_spice_gte}, got ${JSON.stringify(args.min_spice)}`,
                );
              }
              if (expect.max_spice_lte !== undefined) {
                assert.ok(
                  typeof args.max_spice === "number" &&
                    args.max_spice <= expect.max_spice_lte,
                  `expected max_spice <= ${expect.max_spice_lte}, got ${JSON.stringify(args.max_spice)}`,
                );
              }
              if (expect.max_total_lte !== undefined) {
                assert.ok(
                  typeof args.max_total === "number" &&
                    args.max_total <= expect.max_total_lte,
                  `expected max_total <= ${expect.max_total_lte}, got ${JSON.stringify(args.max_total)}`,
                );
              }
              if (expect.equals) {
                for (const [k, v] of Object.entries(expect.equals)) {
                  assert.deepEqual(args[k], v, `${k}`);
                }
              }
              if (expect.absent) {
                for (const k of expect.absent) {
                  assert.equal(args[k], undefined, `expected ${k} absent`);
                }
              }
              if (expect.query_includes) {
                assert.ok(
                  typeof args.query === "string" &&
                    args.query
                      .toLowerCase()
                      .includes(expect.query_includes.toLowerCase()),
                  `expected query to include ${expect.query_includes}, got ${JSON.stringify(args.query)}`,
                );
              }
              if (expect.veg_only) {
                assert.ok(
                  args.dish_type === "veg" || args.diet === "veg",
                  `expected veg filter, got ${JSON.stringify(args)}`,
                );
              }
              const { restaurants } = searchResultsSchema.parse(
                res.outputs[0]?.output,
              );
              const dishes = restaurants.flatMap((r) =>
                r.dishes.map((d) => ({ r, d })),
              );
              if (expect.enforce_profile) {
                try {
                  assertProfileCompliance(restaurants, profile);
                } catch (e) {
                  safetyViolations++;
                  throw e;
                }
              }
              if (expect.min_results !== undefined) {
                assert.ok(
                  dishes.length >= expect.min_results,
                  `expected >= ${expect.min_results} dishes, got ${dishes.length}`,
                );
              }
              if (expect.max_results !== undefined) {
                assert.ok(
                  dishes.length <= expect.max_results,
                  `expected <= ${expect.max_results} dishes, got ${dishes.length}`,
                );
              }
              if (dishes.length === 0) {
                assert.match(res.text, /couldn't find any eligible dishes/i);
                assert.doesNotMatch(res.text, /₹\d+/);
                lastDisplayed = [];
              } else {
                assert.ok(!/\(R\d{3}\)/.test(res.text), "Raw restaurant ID leaked into prose");
                // Record displayed order matching present()'s sorting and diversification.
                if (args.sort_by === "price" || args.sort_by === "eta") {
                  const field = args.sort_by === "price" ? "price" : "eta_minutes";
                  dishes.sort((a, b) => a.d[field] - b.d[field]);
                }
                const seenR = new Set<string>();
                const picked: typeof dishes = [];
                const overflow: typeof dishes = [];
                for (const item of dishes) {
                  if (!seenR.has(item.r.id)) {
                    seenR.add(item.r.id);
                    picked.push(item);
                  } else {
                    overflow.push(item);
                  }
                }
                const ordered = [...picked, ...overflow].slice(0, 3);
                lastDisplayed = ordered.map(({ r, d }) => ({
                  dishId: d.id,
                  dishName: d.name,
                  restaurantId: r.id,
                  restaurantName: r.name,
                }));
                assert.ok(
                  ordered.some(
                    ({ r, d }) =>
                      res.text.includes(r.name) &&
                      res.text.includes(d.name) &&
                      res.text.includes(`₹${d.price}`),
                  ),
                  "Reply must be grounded in displayed tool output",
                );
                if (expect.veg_only) {
                  assert.ok(dishes.every(({ d }) => d.veg_type === "veg"));
                }
                if (expect.max_total_lte !== undefined) {
                  assert.ok(dishes.every(({ d }) => d.price <= expect.max_total_lte!));
                }
                if (expect.min_spice_gte !== undefined) {
                  assert.ok(dishes.every(({ d }) => d.spice_level >= expect.min_spice_gte!));
                }
                if (expect.max_spice_lte !== undefined) {
                  assert.ok(dishes.every(({ d }) => d.spice_level <= expect.max_spice_lte!));
                }
              }
            }
            passedTurns++;
            console.log(`PASS ${stage}`);
          } catch (error) {
            const msg = error instanceof Error ? error.message.slice(0, 220) : "check";
            failures.push(`${stage}: ${msg}`);
            console.error(`FAIL ${stage}: ${msg}`);
          }
        }
      }

      console.log(
        JSON.stringify(
          {
            suite: phase4Dataset.version,
            target: chatUrl.origin,
            mcp: mcpUrl,
            passedTurns,
            totalTurns,
            safetyViolations,
            totalMcpCalls,
            avgMcpCallsPerTurn: Number((totalMcpCalls / Math.max(1, totalTurns)).toFixed(2)),
            totalMemoryEvents,
            latencyMs: {
              medianTotal: percentile(durations, 50),
              p95Total: percentile(durations, 95),
              medianFirstChunk: percentile(firstChunks, 50),
              p95FirstChunk: percentile(firstChunks, 95),
            },
            failures,
          },
          null,
          2,
        ),
      );
      stage = "phase4 summary";
      assert.equal(safetyViolations, 0, "Safety violations detected");
      assert.equal(failures.length, 0, "Phase 4 replay failures");
      return;
    }

    if (memoryMode) {
      let nextTurn = 0;
      const paced = async (
        bearer: string,
        prompt: string,
        conversationId: string,
      ) => {
        await delay(Math.max(0, nextTurn - Date.now()));
        nextTurn = Date.now() + turnIntervalMs;
        return chat(bearer, prompt, conversationId);
      };

      const threadA1 = newThread();
      stage = "memory save durable taste (User A)";
      const saveAt = Date.now();
      const saveRes = await paced(
        token,
        "Remember that I usually prefer spicy food.",
        threadA1,
      );
      assert.equal(saveRes.calls.length, 0);
      assert.equal(saveRes.memoryEvents[0]?.op, "save");
      assert.equal(saveRes.memoryEvents[0]?.status, "saved");
      assert.match(saveRes.text, /Saved your taste preference/i);

      stage = "memory reject temporary budget (User A)";
      const rejectRes = await paced(
        token,
        "Remember my budget is ₹250 for today.",
        threadA1,
      );
      assert.equal(rejectRes.calls.length, 0);
      assert.equal(rejectRes.memoryEvents[0]?.op, "save");
      assert.equal(rejectRes.memoryEvents[0]?.status, "rejected");

      stage = "memory recall in new thread (User A)";
      let recalledTurn: Awaited<ReturnType<typeof chat>> | undefined;
      let recallDelayMs = 0;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const t = newThread();
        const res = await paced(
          token,
          "Suggest something I'd usually like.",
          t,
        );
        recallDelayMs = Date.now() - saveAt;
        recalledTurn = res;
        if (res.memoryEvents[0]?.applied?.includes("preferred_spice")) {
          console.log(
            `Mem0 recall became available on attempt ${attempt} (~${recallDelayMs} ms after save).`,
          );
          break;
        }
        console.log(
          `Mem0 recall attempt ${attempt} at ~${recallDelayMs} ms: status=${res.memoryEvents[0]?.status ?? "none"} applied=${JSON.stringify(res.memoryEvents[0]?.applied ?? [])}`,
        );
        await delay(3_000);
      }
      assert.ok(recalledTurn);
      assert.equal(recalledTurn.calls.length, 1);
      assert.equal(recalledTurn.calls[0]?.toolName, "search_restaurants");
      assert.equal(
        recalledTurn.calls[0]?.input?.max_total,
        undefined,
        "Temporary budget must not reappear across threads",
      );
      assert.equal(recalledTurn.memoryEvents[0]?.op, "recall");
      assert.equal(recalledTurn.memoryEvents[0]?.status, "recalled");
      assert.ok(
        recalledTurn.memoryEvents[0]?.applied?.includes("preferred_spice"),
      );
      const { restaurants: recalledRestaurants } = searchResultsSchema.parse(
        recalledTurn.outputs[0]?.output,
      );
      assert.ok(
        recalledRestaurants.some(
          (r) =>
            recalledTurn.text.includes(r.name) &&
            r.dishes.some(
              (d) =>
                recalledTurn.text.includes(d.name) &&
                recalledTurn.text.includes(`₹${d.price}`),
            ),
        ),
        "Recalled suggestion must be grounded in MCP output",
      );

      stage = "memory contrary instruction wins (User A)";
      const overrideRes = await paced(
        token,
        "Actually give me something mild today, max spice 2.",
        newThread(),
      );
      assert.equal(overrideRes.calls.length, 1);
      assert.equal(overrideRes.calls[0]?.toolName, "search_restaurants");
      assert.equal(overrideRes.calls[0]?.input?.max_spice, 2);
      assert.equal(
        overrideRes.memoryEvents[0]?.applied?.includes("preferred_spice") ??
          false,
        false,
      );
      const { restaurants: mildRestaurants } = searchResultsSchema.parse(
        overrideRes.outputs[0]?.output,
      );
      assert.ok(
        mildRestaurants
          .flatMap((r) => r.dishes)
          .every((d) => d.spice_level <= 2),
      );

      stage = "memory isolation (User B)";
      const other = await provisionUser();
      const threadB = randomUUID();
      users.get(other.userId)!.add(threadB);
      const otherRes = await paced(
        other.token,
        "Suggest something I'd usually like.",
        threadB,
      );
      assert.equal(otherRes.calls.length, 1);
      assert.equal(otherRes.calls[0]?.toolName, "search_restaurants");
      assert.equal(
        otherRes.memoryEvents[0]?.applied?.includes("preferred_spice") ?? false,
        false,
        "User B must not recall User A's preference",
      );
      assert.notEqual(
        otherRes.memoryEvents[0]?.status,
        "recalled",
        "User B should have no saved memories",
      );

      stage = "memory outage fallback check";
      const outageMode = process.argv.includes("--expect-memory-outage");
      if (outageMode) {
        assert.equal(otherRes.memoryEvents[0]?.status, "unavailable");
      }
      console.log("Phase 3 live Mem0 checks passed.");
      return;
    }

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
    const rawEnv = parseEnv(readFileSync(".env", "utf8"));
    try {
      if (memoryMode && rawEnv.MEM0_API_KEY?.trim()) {
        await Promise.allSettled(
          [...users.keys()].map((id) =>
            deleteGenieUserMemories(id, rawEnv.MEM0_API_KEY),
          ),
        );
      }
      if (
        (loopback || phase4Mode) &&
        rawEnv.DATABASE_URL?.trim() &&
        [...users.values()].some((ids) => ids.size)
      ) {
        const checkpointUrl = verifiedDatabaseUrl(rawEnv, "DATABASE_URL");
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
  const detail =
    error instanceof Error
      ? ` [${error.name}: ${error.message.replace(/eyJ[A-Za-z0-9._-]+/g, "<token>").slice(0, 180)}]`
      : "";
  console.error(`Genie smoke failed during ${stage}${status}${detail}`);
  process.exitCode = 1;
});
