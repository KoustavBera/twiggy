import { verifyBearer } from "../../backend/auth/bearer";
import { authJson } from "../../backend/auth/http";
import { serveMcp } from "../../backend/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  try {
    const principal = await verifyBearer(request);
    if (!principal) {
      return authJson({ error: "Valid bearer token required" }, 401, {
        "WWW-Authenticate": "Bearer",
      });
    }
    if (request.method !== "POST") {
      return authJson({ error: "Method not supported" }, 405, {
        Allow: "POST",
      });
    }
    return await serveMcp(request, principal);
  } catch {
    return authJson({ error: "MCP unavailable" }, 503);
  }
}

export { handle as DELETE, handle as GET, handle as POST };
