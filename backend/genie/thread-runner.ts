import { sql } from "drizzle-orm";
import { openDatabase } from "../db/client";
import { appendTurn } from "./history";
import { genieThreadId, openGenieCheckpointer } from "./checkpoints";
import { createGenieTurn } from "./graph";

let run: ReturnType<typeof createGenieTurn> | undefined;

export async function runGenieThread(
  userId: string,
  conversationId: string,
  ...[messages, dependencies, signal]: Parameters<
    ReturnType<typeof createGenieTurn>
  >
) {
  const threadId = genieThreadId(userId, conversationId);
  run ??= createGenieTurn(openGenieCheckpointer(process.env.DATABASE_URL));
  const execute = run;
  const { db, close } = openDatabase(process.env.DATABASE_URL);
  try {
    return await db.transaction(async (tx) => {
      // The checkpoint write must finish before another request reads this thread.
      const [lock] = await tx.execute(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${threadId}, 0)) as acquired`,
      );
      if (!lock?.acquired)
        throw new Error("This chat already has an active request");
      signal.throwIfAborted();
      const turn = await execute(messages, dependencies, signal, threadId);
      const question = messages.at(-1)?.content;
      if (typeof question !== "string") throw new Error("Missing user text");
      await appendTurn(tx, userId, conversationId, question, turn.text);
      return turn;
    });
  } finally {
    await close();
  }
}
