import { z } from "zod";

const textPart = z.object({
  type: z.literal("text"),
  text: z.string().max(4_000),
});
const historyMessage = z.object({
  role: z.enum(["user", "assistant"]),
  parts: z.array(z.object({ type: z.string() }).loose()).max(64),
});

export const genieChatSchema = z
  .strictObject({
    conversationId: z.uuid().transform((id) => id.toLowerCase()),
    messages: z.array(historyMessage).min(1).max(24),
  })
  .refine(({ messages }) => {
    const last = messages.at(-1);
    return (
      last?.role === "user" &&
      last.parts.some((part) => {
        const text = textPart.safeParse(part);
        return text.success && Boolean(text.data.text.trim());
      })
    );
  }, "A new user message is required");

export function toGenieMessages(
  messages: z.infer<typeof genieChatSchema>["messages"],
) {
  return messages.flatMap(({ role, parts }) => {
    const content = parts
      .flatMap((part) => {
        const text = textPart.safeParse(part);
        return text.success ? [text.data.text.trim()] : [];
      })
      .join("\n")
      .trim();
    return content ? [{ role, content }] : [];
  });
}

export function resolveGenieMcpUrl(env: Record<string, string | undefined>) {
  const production = env.VERCEL_PROJECT_PRODUCTION_URL;
  const origin =
    env.GENIE_MCP_URL ||
    env.MCP_BASE_URL ||
    (production ? `https://${production}` : "http://localhost:3000");
  const url = new URL(origin);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["/", "/mcp", "/mcp/"].includes(url.pathname)
  ) {
    throw new Error("Invalid Genie MCP endpoint");
  }
  url.pathname = "/mcp";
  return url.href;
}
