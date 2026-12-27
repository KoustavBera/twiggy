import { z } from "zod";
import { verifyRequestIdentity } from "../../../../backend/auth/bearer";
import { authJson } from "../../../../backend/auth/http";
import { serveMcp } from "../../../../backend/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const mcpCallBodySchema = z.object({
  name: z.enum([
    "view_cart",
    "add_to_cart",
    "update_cart",
    "preview_order",
    "place_order",
    "track_order",
    "get_order_history",
  ]),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

export async function POST(request: Request) {
  try {
    const auth = await verifyRequestIdentity(request);
    if (!auth.ok) {
      const response = authJson({ error: auth.error }, auth.status);
      return auth.applyCookies ? auth.applyCookies(response) : response;
    }

    const input = mcpCallBodySchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!input.success) {
      return auth.identity.applyCookies(
        authJson({ error: "Invalid MCP tool call" }, 400),
      );
    }

    const mcpRequest = new Request("https://internal.local/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.identity.token}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: input.data.name,
          arguments: input.data.arguments,
        },
      }),
      signal: request.signal,
    });

    const mcpResponse = await serveMcp(mcpRequest, {
      token: auth.identity.token,
      userId: auth.identity.userId,
    });
    const headers = new Headers(mcpResponse.headers);
    headers.set("Cache-Control", "no-store");
    return auth.identity.applyCookies(
      new Response(mcpResponse.body, {
        status: mcpResponse.status,
        statusText: mcpResponse.statusText,
        headers,
      }),
    );
  } catch {
    return authJson({ error: "MCP unavailable" }, 503);
  }
}
