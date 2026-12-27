import { z } from "zod";
import { verifyRequestIdentity } from "../../../backend/auth/bearer";
import { authJson } from "../../../backend/auth/http";
import { openDatabase } from "../../../backend/db/client";
import {
  listChats,
  loadChat,
  renameChat,
  deleteChat,
} from "../../../backend/genie/history";

const idSchema = z.uuid().transform((id) => id.toLowerCase());
const rename = z.strictObject({ title: z.string().trim().min(1).max(100) });
export async function GET(request: Request) {
  try {
    const auth = await verifyRequestIdentity(request);
    if (!auth.ok) {
      const response = authJson({ error: auth.error }, auth.status);
      return auth.applyCookies ? auth.applyCookies(response) : response;
    }
    const { userId, applyCookies } = auth.identity;
    const respond = (data: object, status = 200) =>
      applyCookies(authJson(data, status));
    const query = new URL(request.url).searchParams;
    const id = idSchema.safeParse(query.get("id"));
    const invalid = () => respond({ error: "Invalid chat request" }, 400);
    const missing = () => respond({ error: "Chat unavailable" }, 404);
    if (!id.success && (query.has("id") || request.method !== "GET"))
      return invalid();
    const { db, close } = openDatabase(process.env.DATABASE_URL);
    try {
      if (!id.success) return respond({ chats: await listChats(db, userId) });
      if (request.method === "GET") {
        const messages = await loadChat(db, userId, id.data);
        return messages.length ? respond({ messages }) : missing();
      }
      if (request.method === "PATCH") {
        const input = rename.safeParse(await request.json().catch(() => null));
        if (!input.success) return invalid();
        return (await renameChat(db, userId, id.data, input.data.title))
          ? respond({ ok: true })
          : missing();
      }
      if (request.method === "DELETE")
        return (await deleteChat(db, userId, id.data))
          ? respond({ ok: true })
          : missing();
      return invalid();
    } finally {
      await close();
    }
  } catch {
    return authJson({ error: "Chat history unavailable" }, 503);
  }
}
export const PATCH = GET;
export const DELETE = GET;
