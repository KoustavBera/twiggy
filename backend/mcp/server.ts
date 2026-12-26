import { readCart } from "../commerce/cart";
import {
  cartSnapshotSchema,
  viewCartArgumentsSchema,
} from "../contracts/gate1";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

export async function serveMcp(
  request: Request,
  principal: { token: string; userId: string },
) {
  const server = new McpServer({ name: "twiggy", version: "0.1.0" });
  server.registerTool(
    "view_cart",
    {
      description: "Read your current cart, quantities and total in INR.",
      inputSchema: viewCartArgumentsSchema,
      outputSchema: cartSnapshotSchema,
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const cart = await readCart(principal.userId);
        const quantity = cart.items.reduce(
          (sum, item) => sum + item.quantity,
          0,
        );
        const text = quantity
          ? `Cart contains ${quantity} servings. Total ₹${cart.total}.`
          : "Your cart is empty.";
        return { content: [{ type: "text", text }], structuredContent: cart };
      } catch {
        return {
          isError: true,
          content: [
            { type: "text", text: "Could not read your cart. Try again." },
          ],
        };
      }
    },
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, {
      authInfo: {
        token: principal.token,
        clientId: principal.userId,
        scopes: [],
      },
    });
  } finally {
    await server.close();
  }
}
