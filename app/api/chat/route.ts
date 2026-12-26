import { searchResultsSchema } from "../../../backend/contracts/search";
import { createGroq } from "@ai-sdk/groq";
import { ToolLoopAgent, stepCountIs } from "ai";
import { verifyBearer } from "../../../backend/auth/bearer";
import { authJson } from "../../../backend/auth/http";
import {
  genieChatSchema,
  resolveGenieMcpUrl,
  toGenieMessages,
} from "../../../backend/genie/chat-input";
import { connectGenieMcp, genieToolSchemas } from "../../../backend/genie/mcp";
import { genieInstructions } from "../../../prompts/genie-v2";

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
    const identity = await verifyBearer(request);
    if (!identity)
      return authJson({ error: "Sign in to chat with Genie." }, 401);
    const input = genieChatSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!input.success)
      return authJson({ error: "Send a valid chat message." }, 400);

    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey || (process.env.MODEL_PROVIDER ?? "groq") !== "groq") {
      return authJson({ error: "Genie is unavailable. Try again later." }, 503);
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

    const agent = new ToolLoopAgent({
      model: createGroq({ apiKey })(
        process.env.MODEL_NAME?.trim() || "openai/gpt-oss-120b",
      ),
      instructions: genieInstructions,
      temperature: 0,
      tools,
      prepareStep: ({ steps }) => {
        const results = steps.at(-1)?.toolResults;
        if (results?.length === 1) {
          const result = results[0];
          if (
            result.toolName === "search_restaurants" &&
            searchResultsSchema.safeParse(result.output).data?.restaurants
              .length
          )
            return { activeTools: [] };
        }
        return {};
      },
      stopWhen: stepCountIs(4),
      maxOutputTokens: 1000,
      maxRetries: 2,
    });
    const result = await agent.stream({
      messages: toGenieMessages(input.data.messages),
      abortSignal: signal,
    });
    return result.toUIMessageStreamResponse({
      sendReasoning: false,
      headers: { "Cache-Control": "no-store" },
      onError: () => "Genie could not complete this step. Please try again.",
      onFinish: close,
    });
  } catch {
    await close();
    return authJson({ error: "Genie is unavailable. Try again shortly." }, 503);
  }
}
