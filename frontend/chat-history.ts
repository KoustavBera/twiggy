import { z } from "zod";

const chat = z.object({
  id: z.uuid(),
  title: z.string(),
  updatedAt: z.number(),
});
const transcript = z.object({
  messages: z.array(
    z.object({
      id: z.uuid(),
      role: z.enum(["user", "assistant"]),
      parts: z.array(z.object({ type: z.literal("text"), text: z.string() })),
    }),
  ),
});
export type ChatSession = z.infer<typeof chat>;

async function request(id?: string, method = "GET", title?: string) {
  const response = await fetch(
    "/api/conversations" + (id ? "?id=" + encodeURIComponent(id) : ""),
    {
      method,
      cache: "no-store",
      credentials: "same-origin",
      ...(title !== undefined
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title }),
          }
        : {}),
    },
  );
  if (!response.ok)
    throw new Error(
      response.status === 401
        ? "Sign in again to access chats."
        : "Chat unavailable. Please try again.",
    );
  return response.json();
}
export async function recentChats() {
  return z.object({ chats: z.array(chat) }).parse(await request()).chats;
}
export async function readChat(id: string) {
  return transcript.parse(await request(id)).messages;
}
export async function editChat(id: string, title?: string) {
  await request(id, title === undefined ? "DELETE" : "PATCH", title);
}
