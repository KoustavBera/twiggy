import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { parseGate1BackendEnv } from "../backend/config/env";
import { evalTokenResponseSchema } from "../backend/contracts/gate1";
import { searchResultsSchema } from "../backend/contracts/search";
import { resolveGenieMcpUrl } from "../backend/genie/chat-input";
import { connectGenieMcp, genieToolSchemas } from "../backend/genie/mcp";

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

async function chat(token: string, prompt: string) {
  const response = await jsonPost(
    chatUrl,
    { messages: [{ role: "user", parts: [{ type: "text", text: prompt }] }] },
    token,
  );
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
  return { events, text: deltas.map((event) => event.delta).join("") };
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
    diet: "veg",
    allergens: ["peanut"],
    budget: 500,
  });
  assert.equal(provision.status, 200);
  const { token } = evalTokenResponseSchema.parse(await provision.json());
  const { data } = await auth.getUser(token);
  assert.ok(data.user?.app_metadata.twiggy_eval);
  const userId = data.user.id;

  try {
    stage = "deployed MCP discovery";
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
        "Deployed MCP exposes all three read tools and returns a real Mysore Masala Dosa match.",
      );
    } finally {
      await mcp.close();
    }

    if (process.argv.includes("--discover-only")) return;

    stage = "chat authentication";
    const unauthenticated = await jsonPost(chatUrl, { messages: [] });
    assert.equal(unauthenticated.status, 401);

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
