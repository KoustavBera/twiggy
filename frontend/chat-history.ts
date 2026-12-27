import type { UIMessage } from "ai";
import { z } from "zod";

const thread = z.object({
  id: z.uuid(),
  updatedAt: z.number(),
  title: z.string(),
  messages: z.array(
    z.object({
      id: z.string(),
      role: z.enum(["user", "assistant"]),
      parts: z.array(z.object({ type: z.literal("text"), text: z.string() })),
    }),
  ),
});
export const chatPrefix = (owner: string) => "twiggy:chat:" + owner + ":";
export function saveThread(
  storage: Storage,
  owner: string,
  id: string,
  messages: UIMessage[],
) {
  const text = messages.flatMap(({ role, id, parts }) => {
    const body = parts
      .flatMap((p) => (p.type === "text" ? [p.text] : []))
      .join("\n")
      .trim();
    return role === "system" || !body
      ? []
      : [{ role, id, parts: [{ type: "text", text: body }] }];
  });
  const title = text.find((m) => m.role === "user")?.parts[0].text;
  if (!title) return;
  storage.setItem(
    chatPrefix(owner) + id,
    JSON.stringify({
      id,
      updatedAt: Date.now(),
      title: title.length > 42 ? title.slice(0, 42).trim() + "…" : title,
      messages: text,
    }),
  );
}
export function readThreads(storage: Storage, owner: string) {
  const prefix = chatPrefix(owner);
  return Object.keys(storage)
    .filter((k) => k.startsWith(prefix))
    .flatMap((k) => {
      try {
        const item = thread.parse(JSON.parse(storage.getItem(k) ?? "null"));
        return prefix + item.id === k ? [item] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
