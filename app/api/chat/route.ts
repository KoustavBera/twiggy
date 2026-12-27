import { createGroq } from "@ai-sdk/groq";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { verifyRequestIdentity } from "../../../backend/auth/bearer";
import { authJson } from "../../../backend/auth/http";
import {
  genieChatSchema,
  resolveGenieMcpUrl,
  toGenieMessages,
} from "../../../backend/genie/chat-input";
import {
  genieChatErrorMessage,
  genieRateLimitMessage,
} from "../../../backend/genie/chat-errors";
import {
  GenieDecisionError,
  genieErrorDetails,
} from "../../../backend/genie/diagnostics";
import { decideGenieTurn, type GenieUsage } from "../../../backend/genie/graph";
import { openGenieMemory } from "../../../backend/genie/memory";
import type { GroqQuota } from "../../../backend/genie/quota";
import { runGenieThread } from "../../../backend/genie/thread-runner";
import { connectGenieMcp, genieToolSchemas } from "../../../backend/genie/mcp";

export const runtime = "nodejs";
export const maxDuration = 60;

function sanitizeToolOutput(toolName: string, output: unknown): unknown {
  if (typeof output !== "object" || output === null) return output;
  if (toolName === "preview_order" || toolName === "place_order") {
    const copy = { ...(output as Record<string, unknown>) };
    delete copy.confirmation_id;
    return copy;
  }
  return output;
}

function readToolErrorText(output: unknown): string {
  if (typeof output === "object" && output !== null) {
    const record = output as {
      _meta?: Record<string, unknown>;
      content?: Array<{ text?: unknown }>;
    };
    const meta = record._meta?.["twiggy/cart_error"] as
      { message?: unknown } | undefined;
    const raw =
      typeof meta?.message === "string"
        ? meta.message
        : typeof record.content?.[0]?.text === "string"
          ? record.content[0].text
          : "";
    if (raw.trim()) {
      return raw
        .replace(
          /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
          "[redacted]",
        )
        .slice(0, 240);
    }
  }
  return "This action needs attention. Check Genie's reply below.";
}

export async function POST(request: Request) {
  let client: Awaited<ReturnType<typeof connectGenieMcp>> | undefined;
  const close = async () => {
    request.signal.removeEventListener("abort", onAbort);
    const active = client;
    client = undefined;
    await active?.close().catch(() => undefined);
  };
  const onAbort = () => {
    void close();
  };
  try {
    const auth = await verifyRequestIdentity(request);
    if (!auth.ok) {
      const response = authJson(
        {
          error:
            auth.status === 403 ? auth.error : "Sign in to chat with Genie.",
        },
        auth.status,
      );
      return auth.applyCookies ? auth.applyCookies(response) : response;
    }
    const { identity } = auth;
    const input = genieChatSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!input.success) {
      return identity.applyCookies(
        authJson({ error: "Send a valid chat message." }, 400),
      );
    }

    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey || (process.env.MODEL_PROVIDER ?? "groq") !== "groq") {
      return identity.applyCookies(
        authJson({ error: "Genie is unavailable. Try again later." }, 503),
      );
    }
    const url = resolveGenieMcpUrl(process.env);
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(55_000),
    ]);
    client = await connectGenieMcp(url, identity.token, signal);
    request.signal.addEventListener("abort", onAbort, { once: true });
    const definitions = await client.listTools({
      options: { signal, timeout: 10_000 },
    });
    const names = new Set(definitions.tools.map(({ name }) => name));
    if (Object.keys(genieToolSchemas).some((name) => !names.has(name))) {
      await close();
      return authJson(
        { error: "Genie's commerce tools are unavailable." },
        503,
      );
    }
    const tools = client.toolsFromDefinitions(definitions, {
      schemas: genieToolSchemas,
    });

    const modelName = process.env.MODEL_NAME?.trim() || "openai/gpt-oss-120b";
    const model = createGroq({ apiKey })(modelName);
    const genieMemory = openGenieMemory(process.env.MEM0_API_KEY);
    const messages = toGenieMessages(input.data.messages).slice(-1);
    const stream = createUIMessageStream({
      async execute({ writer }) {
        let lastToolCallId = crypto.randomUUID();
        let startedTool = false;
        let latestQuota: GroqQuota | null = null;
        let latestUsage: GenieUsage | null = null;
        writer.write({ type: "start" });
        writer.write({ type: "start-step" });
        let text: string;
        let finishReason: "stop" | "error" = "stop";
        try {
          const turn = await runGenieThread(
            identity.userId,
            input.data.conversationId,
            messages,
            {
              decide: (latest, abortSignal, thread) =>
                decideGenieTurn(
                  model,
                  latest,
                  abortSignal,
                  thread,
                  (quota) => {
                    latestQuota = quota;
                  },
                  (usage) => {
                    latestUsage = usage;
                  },
                ),
              memory: {
                saveTaste: (taste, abortSignal) =>
                  genieMemory.saveTaste(identity.userId, taste, abortSignal),
                recallTastes: (query, abortSignal) =>
                  genieMemory.recallTastes(identity.userId, query, abortSignal),
              },
              tools: {
                search_restaurants: async (args, abortSignal) =>
                  tools.search_restaurants.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                get_menu: async (args, abortSignal) =>
                  tools.get_menu.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                view_cart: async (args, abortSignal) =>
                  tools.view_cart.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                add_to_cart: async (args, abortSignal) =>
                  tools.add_to_cart.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                update_cart: async (args, abortSignal) =>
                  tools.update_cart.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                preview_order: async (args, abortSignal) =>
                  tools.preview_order.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                place_order: async (args, abortSignal) =>
                  tools.place_order.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                track_order: async (args, abortSignal) =>
                  tools.track_order.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                cancel_order: async (args, abortSignal) =>
                  tools.cancel_order.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
                get_order_history: async (args, abortSignal) =>
                  tools.get_order_history.execute(args, {
                    abortSignal,
                    toolCallId: lastToolCallId,
                    messages,
                  }),
              },
              onToolCall(toolName, toolInput, callId) {
                startedTool = true;
                lastToolCallId = callId ?? crypto.randomUUID();
                writer.write({
                  type: "tool-input-available",
                  toolCallId: lastToolCallId,
                  toolName,
                  input: toolName === "place_order" ? {} : toolInput,
                });
              },
              onToolResult(toolName, output, callId, isError) {
                const targetId = callId ?? lastToolCallId;
                if (isError) {
                  writer.write({
                    type: "tool-output-error",
                    toolCallId: targetId,
                    errorText: readToolErrorText(output),
                  });
                } else {
                  writer.write({
                    type: "tool-output-available",
                    toolCallId: targetId,
                    output: sanitizeToolOutput(toolName, output),
                  });
                }
              },
            },
            signal,
          );
          if (turn.memoryTrace) {
            writer.write({
              type: "data-memory",
              data: turn.memoryTrace,
            });
          }
          if (latestQuota) {
            writer.write({
              type: "data-quota",
              data: latestQuota,
            });
          }
          if (latestUsage || turn.toolLatencyMs > 0 || turn.toolCallCount > 0) {
            const u = latestUsage as GenieUsage | null;
            writer.write({
              type: "data-usage",
              data: {
                model: modelName,
                inputTokens: u?.inputTokens ?? null,
                outputTokens: u?.outputTokens ?? null,
                totalTokens: u?.totalTokens ?? null,
                toolCalls: turn.toolCallCount,
                toolLatencyMs: turn.toolLatencyMs,
              },
            });
          }
          text = turn.text;
        } catch (error) {
          if (request.signal.aborted) {
            writer.write({ type: "abort" });
            return;
          }
          const decisionFailed = error instanceof GenieDecisionError;
          const details = decisionFailed
            ? error.details
            : genieErrorDetails(error);
          console.error("Genie chat turn failed", {
            stage: decisionFailed ? "interpret" : "turn",
            startedTool,
            ...details,
          });
          if (latestQuota)
            writer.write({ type: "data-quota", data: latestQuota });
          if (!startedTool) {
            writer.write({
              type: "error",
              errorText:
                decisionFailed && details.statusCode === 429
                  ? genieRateLimitMessage
                  : genieChatErrorMessage,
            });
            return;
          }
          finishReason = "error";
          text = "I couldn't complete that lookup. Please try again.";
          writer.write({
            type: "tool-output-error",
            toolCallId: lastToolCallId,
            errorText: text,
          });
        } finally {
          await close();
        }
        const id = crypto.randomUUID();
        writer.write({ type: "text-start", id });
        writer.write({ type: "text-delta", id, delta: text });
        writer.write({ type: "text-end", id });
        writer.write({ type: "finish-step" });
        writer.write({ type: "finish", finishReason });
      },
      onError(error) {
        console.error("Genie chat stream failed", genieErrorDetails(error));
        return genieChatErrorMessage;
      },
    });
    return identity.applyCookies(
      createUIMessageStreamResponse({
        stream,
        headers: { "Cache-Control": "no-store" },
      }),
    );
  } catch (error) {
    if (!request.signal.aborted) {
      console.error("Genie chat setup failed", genieErrorDetails(error));
    }
    await close();
    return authJson({ error: "Genie is unavailable. Try again shortly." }, 503);
  }
}
