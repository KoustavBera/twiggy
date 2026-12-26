import assert from "node:assert/strict";
import { test } from "node:test";
import {
  genieChatSchema,
  toGenieMessages,
  resolveGenieMcpUrl,
} from "../backend/genie/chat-input";

test("rejects client identity claims, system messages and unanswered tool history", () => {
  const message = {
    role: "user",
    parts: [{ type: "text", text: "Find dosa" }],
  };
  assert.equal(
    genieChatSchema.safeParse({ messages: [message], userId: "other" }).success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({ messages: [{ ...message, role: "system" }] })
      .success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({ messages: [{ ...message, role: "assistant" }] })
      .success,
    false,
  );
  assert.equal(
    genieChatSchema.safeParse({
      messages: [{ ...message, parts: [{ type: "tool-search_restaurants" }] }],
    }).success,
    false,
  );
});

test("drops client-provided tool frames and uses only text history", () => {
  const input = genieChatSchema.parse({
    messages: [
      {
        role: "assistant",
        parts: [
          { type: "tool-search_restaurants", output: { fake: true } },
          { type: "text", text: "What cuisine?" },
        ],
      },
      { role: "user", parts: [{ type: "text", text: "South Indian" }] },
    ],
  });
  assert.deepEqual(toGenieMessages(input.messages), [
    { role: "assistant", content: "What cuisine?" },
    { role: "user", content: "South Indian" },
  ]);
});

test("normalizes configured MCP URLs and rejects unsafe origins", () => {
  assert.equal(
    resolveGenieMcpUrl({ MCP_BASE_URL: "https://example.com/" }),
    "https://example.com/mcp",
  );
  assert.equal(
    resolveGenieMcpUrl({
      GENIE_MCP_URL: "https://example.com/mcp",
      MCP_BASE_URL: "http://localhost:3000",
    }),
    "https://example.com/mcp",
  );
  assert.equal(
    resolveGenieMcpUrl({ VERCEL_PROJECT_PRODUCTION_URL: "example.vercel.app" }),
    "https://example.vercel.app/mcp",
  );
  for (const value of [
    "http://example.com",
    "https://user@example.com",
    "https://example.com/mcp?a=b",
    "https://example.com/elsewhere",
  ]) {
    assert.throws(() => resolveGenieMcpUrl({ GENIE_MCP_URL: value }));
  }
});
