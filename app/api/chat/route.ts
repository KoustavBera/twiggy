import { createGroq } from "@ai-sdk/groq";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { verifyRequestIdentity } from "../../../backend/auth/bearer";
import { authJson } from "../../../backend/auth/http";
import {
  genieChatSchema,
  resolveGenieMcpUrl,
  toGenieMessages,
} from "../../../backend/genie/chat-input";
import { decideGenieTurn } from "../../../backend/genie/graph";
import { genieThreadId } from "../../../backend/genie/checkpoints";
import { openGenieMemory } from "../../../backend/genie/memory";
import type { GroqQuota } from "../../../backend/genie/quota";
import { runGenieThread } from "../../../backend/genie/thread-runner";
import { connectGenieMcp, genieToolSchemas } from "../../../backend/genie/mcp";

export const runtime = "nodejs";
export const maxDuration = 60;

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
        { error: "Genie's menu and search tools are unavailable." },
        503,
      );
    }
    const tools = client.toolsFromDefinitions(definitions, {
      schemas: genieToolSchemas,
    });

    const model = createGroq({ apiKey })(
      process.env.MODEL_NAME?.trim() || "openai/gpt-oss-120b",
    );
    const genieMemory = openGenieMemory(process.env.MEM0_API_KEY);
    const messages = toGenieMessages(input.data.messages).slice(-1);
    const threadId = genieThreadId(identity.userId, input.data.conversationId);
    const stream = createUIMessageStream({
      async execute({ writer }) {
        const toolCallId = crypto.randomUUID();
        let startedTool = false;
        let latestQuota: GroqQuota | null = null;
        writer.write({ type: "start" });
        writer.write({ type: "start-step" });
        let text: string;
        let finishReason: "stop" | "error" = "stop";
        try {
          const turn = await runGenieThread(
            threadId,
            messages,
            {
              decide: (latest, abortSignal, thread) =>
                decideGenieTurn(model, latest, abortSignal, thread, (quota) => {
                  latestQuota = quota;
                }),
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
                    toolCallId,
                    messages,
                  }),
                get_menu: async (args, abortSignal) =>
                  tools.get_menu.execute(args, {
                    abortSignal,
                    toolCallId,
                    messages,
                  }),
                view_cart: async (args, abortSignal) =>
                  tools.view_cart.execute(args, {
                    abortSignal,
                    toolCallId,
                    messages,
                  }),
              },
              onToolCall(toolName, input) {
                startedTool = true;
                writer.write({
                  type: "tool-input-available",
                  toolCallId,
                  toolName,
                  input,
                });
              },
            },
            signal,
          );
          if (turn.result) {
            writer.write({
              type: "tool-output-available",
              toolCallId,
              output: turn.result.output,
            });
          }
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
          text = turn.text;
        } catch {
          if (request.signal.aborted) {
            writer.write({ type: "abort" });
            return;
          }
          if (!startedTool) throw new Error("Genie decision failed");
          finishReason = "error";
          text = "I couldn't complete that lookup. Please try again.";
          writer.write({
            type: "tool-output-error",
            toolCallId,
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
      onError: () => "Genie could not complete this step. Please try again.",
    });
    return identity.applyCookies(
      createUIMessageStreamResponse({
        stream,
        headers: { "Cache-Control": "no-store" },
      }),
    );
  } catch {
    await close();
    return authJson({ error: "Genie is unavailable. Try again shortly." }, 503);
  }
}
