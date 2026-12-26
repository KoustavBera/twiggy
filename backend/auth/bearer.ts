import { z } from "zod";
import { supabaseAuth } from "./supabase";

const expiryClaim = z.object({ exp: z.number().int().nonnegative() });

export async function verifyBearer(request: Request) {
  const header = request.headers.get("Authorization") ?? "";
  if (header.length > 8192) return null;
  const match = /^Bearer ([\w-]+\.([\w-]+)\.[\w-]+)$/i.exec(header);
  if (!match) return null;
  const [, token, payload] = match;

  // Unverified claims can only reject a request. Supabase must verify the
  // token and return the user before that user can reach the MCP server.
  try {
    const claims = expiryClaim.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    if (!claims.success || claims.data.exp <= Math.floor(Date.now() / 1000))
      return null;
  } catch {
    return null;
  }

  const { data, error } = await supabaseAuth().getUser(token);
  if (error && (!error.status || error.status === 429 || error.status >= 500)) {
    throw new Error("Auth verification unavailable");
  }
  if (error || !data.user) return null;
  return { token, userId: data.user.id };
}
