import assert from "node:assert/strict";
import { test } from "node:test";
import { createGroq } from "@ai-sdk/groq";
import { decideGenieTurn } from "../backend/genie/graph";
import { genieErrorDetails } from "../backend/genie/diagnostics";
import { groqQuotaWaitMs, parseGroqQuota } from "../backend/genie/quota";
import { emptyThread } from "../backend/genie/thread-state";

const messages = [
  {
    role: "user" as const,
    content: "Show me Mysore Masala Dosa from Chaat Hub 1.",
  },
];
const signal = new AbortController().signal;

function groqReply(reply: () => Response) {
  return createGroq({
    apiKey: "test-key",
    fetch: async () => reply(),
  })("openai/gpt-oss-120b");
}

function completion(decision: unknown) {
  return Response.json({
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: JSON.stringify({ decision }) },
        finish_reason: "stop",
      },
    ],
  });
}

test("Groq best-effort decisions can omit unused nullable fields", async () => {
  const decision = {
    action: "search_restaurants",
    change: "new",
    dish_query: "Mysore Masala Dosa",
    restaurant_name: "Chaat Hub 1",
    max_dish_price_inr: null,
  };
  assert.deepEqual(
    await decideGenieTurn(
      groqReply(() => completion(decision)),
      messages,
      signal,
      emptyThread,
    ),
    {
      ...decision,
      max_dish_price_inr: null,
      heat: null,
      sort_by: null,
      input: null,
    },
  );
});

test("Groq validation diagnostics retain issue paths without response values", async () => {
  const decision = {
    action: "search_restaurants",
    change: "new",
    max_dish_price_inr: null,
    input: { cuisine: "private-provider-value" },
  };
  await assert.rejects(
    decideGenieTurn(
      groqReply(() => completion(decision)),
      messages,
      signal,
      emptyThread,
    ),
    (error: unknown) => {
      const details = genieErrorDetails(error);
      assert.ok(details.errorTypes.includes("ZodError"));
      assert.deepEqual(details.issuePaths, ["decision.input.cuisine"]);
      assert.doesNotMatch(JSON.stringify(details), /private-provider-value/);
      return true;
    },
  );
});

test("Groq 429 preserves its status and reads only safe quota headers without retrying", async () => {
  let requests = 0;
  const model = groqReply(() => {
    requests++;
    return Response.json(
      { error: { message: "private-provider-value" } },
      {
        status: 429,
        headers: { "x-ratelimit-remaining-requests": "0", "Retry-After": "42" },
      },
    );
  });
  const cooldowns: Array<number | undefined> = [];
  const remaining: Array<number | null> = [];
  await assert.rejects(
    decideGenieTurn(model, messages, signal, emptyThread, (quota) => {
      remaining.push(quota.remainingRequests);
      cooldowns.push(quota.retryAfterSeconds);
    }),
    (error: unknown) => {
      assert.deepEqual(genieErrorDetails(error), {
        errorTypes: ["APICallError"],
        statusCode: 429,
        issuePaths: [],
      });
      return true;
    },
  );
  assert.equal(requests, 1);
  assert.deepEqual(remaining, [0]);
  assert.deepEqual(cooldowns, [42]);
});

test("a 429 without a valid Retry-After uses a short cooldown even without quota counters", () => {
  const now = new Date("2026-12-27T16:50:00Z");
  assert.equal(parseGroqQuota(undefined, now, true)?.retryAfterSeconds, 5);
  assert.equal(
    parseGroqQuota({ "retry-after": "untrusted" }, now, true)
      ?.retryAfterSeconds,
    5,
  );
  assert.equal(parseGroqQuota({ "retry-after": "42" }, now), null);
});

test("successful replies use the longest depleted quota window before another send", () => {
  const headers = {
    "x-ratelimit-remaining-requests": "0",
    "x-ratelimit-reset-requests": "2m59.56s",
    "x-ratelimit-remaining-tokens": "0",
    "x-ratelimit-reset-tokens": "7.66s",
  };
  assert.equal(groqQuotaWaitMs(parseGroqQuota(headers)!), 179_560);
  assert.equal(
    groqQuotaWaitMs(
      parseGroqQuota({
        ...headers,
        "x-ratelimit-remaining-requests": "47",
      })!,
    ),
    7_660,
  );
  assert.equal(
    parseGroqQuota(headers, new Date(), true)?.retryAfterSeconds,
    180,
  );
  assert.equal(
    groqQuotaWaitMs(
      parseGroqQuota(
        {
          ...headers,
          "retry-after": "9",
        },
        new Date(),
        true,
      )!,
    ),
    9_000,
  );
});
