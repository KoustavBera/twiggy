import { and, desc, eq, sql } from "drizzle-orm";
import type { openDatabase } from "../db/client";
import { conversations as chats, chatMessages as messages } from "../db/schema";
import { genieThreadId } from "./checkpoints";

type DB = Omit<ReturnType<typeof openDatabase>["db"], "$client">;
type Transaction = Parameters<Parameters<DB["transaction"]>[0]>[0];

export function historyText(text: string) {
  return text
    .replace(/\bBearer\s+[^\s"']+/gi, "[credential]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[credential]")
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, "[private ID]")
    .replaceAll("\0", "");
}
const owned = (owner: string, id: string) =>
  and(eq(chats.userId, owner), eq(chats.id, id));

export async function appendTurn(
  tx: Transaction,
  userId: string,
  id: string,
  question: string,
  answer: string,
) {
  const content = historyText(question);
  await tx
    .insert(chats)
    .values({
      userId,
      id,
      title: Array.from(content).slice(0, 60).join("") || "New chat",
    })
    .onConflictDoUpdate({
      target: [chats.userId, chats.id],
      set: { updatedAt: sql`clock_timestamp()` },
    });
  await tx.insert(messages).values([
    { userId, conversationId: id, role: "user", content },
    {
      userId,
      conversationId: id,
      role: "assistant",
      content: historyText(answer),
    },
  ]);
}

export async function listChats(db: DB, userId: string) {
  const rows = await db
    .select({ id: chats.id, title: chats.title, updatedAt: chats.updatedAt })
    .from(chats)
    .where(eq(chats.userId, userId))
    .orderBy(desc(chats.updatedAt));
  return rows.map((row) => ({ ...row, updatedAt: row.updatedAt.getTime() }));
}
export async function loadChat(db: DB, userId: string, id: string) {
  const rows = await db
    .select({ id: messages.id, role: messages.role, content: messages.content })
    .from(messages)
    .where(and(eq(messages.userId, userId), eq(messages.conversationId, id)))
    .orderBy(messages.position);
  return rows.map(({ id, role, content }) => ({
    id,
    role,
    parts: [{ type: "text" as const, text: content }],
  }));
}
export async function renameChat(
  db: DB,
  userId: string,
  id: string,
  title: string,
) {
  return (
    (
      await db
        .update(chats)
        .set({ title: historyText(title) })
        .where(owned(userId, id))
        .returning({ id: chats.id })
    ).length > 0
  );
}
export async function deleteChat(db: DB, userId: string, id: string) {
  const thread = genieThreadId(userId, id);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${thread},0))`,
    );
    const removed = await tx
      .delete(chats)
      .where(owned(userId, id))
      .returning({ id: chats.id });
    if (!removed.length) return false;
    // Delete the associated LangGraph state under the same lock as the turn.
    await tx.execute(
      sql`delete from twiggy_private.checkpoint_writes where thread_id=${thread}`,
    );
    await tx.execute(
      sql`delete from twiggy_private.checkpoint_blobs where thread_id=${thread}`,
    );
    await tx.execute(
      sql`delete from twiggy_private.checkpoints where thread_id=${thread}`,
    );
    return true;
  });
}
