import { readOrderHistory, readOrderStatus } from "../commerce/order-lifecycle";
import {
  orderHistoryArgumentsSchema,
  orderHistorySchema,
  orderLookupSchema,
  orderTrackingSchema,
} from "../contracts/order";
import { placeOrder } from "../commerce/order";
import {
  placeOrderArgumentsSchema,
  placeOrderOutputSchema,
} from "../contracts/order";
import { previewOrder } from "../commerce/preview";
import {
  orderPreviewSchema,
  previewOrderArgumentsSchema,
} from "../contracts/preview";
import { getMenu } from "../commerce/menu";
import { menuArgumentsSchema, menuResultsSchema } from "../contracts/menu";
import { OrderingConstraintError } from "../commerce/checks";
import { searchRestaurants } from "../commerce/search";
import {
  searchArgumentsSchema,
  searchResultsSchema,
} from "../contracts/search";
import {
  addToCart,
  cartErrorDetails,
  readCart,
  updateCart,
} from "../commerce/cart";
import {
  addToCartArgumentsSchema,
  updateCartToolArgumentsSchema,
} from "../contracts/cart";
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
  server.registerTool(
    "add_to_cart",
    {
      description:
        "Add servings of a catalogue dish to your cart. Returns the current mutation snapshot with total in INR and ETA in minutes. Ask before approving a restaurant switch or default budget overrun.",
      inputSchema: addToCartArgumentsSchema,
      outputSchema: cartSnapshotSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const cart = await addToCart(principal.userId, input);
        return {
          content: [
            {
              type: "text",
              text: `Cart updated. Total ₹${cart.total}, ETA ${cart.eta_minutes} min.`,
            },
          ],
          structuredContent: cart,
        };
      } catch (error) {
        const details = cartErrorDetails(
          error,
          "Could not update your cart. Try again.",
        );
        return {
          isError: true,
          content: [{ type: "text", text: details.message }],
          _meta: { "twiggy/cart_error": details },
        };
      }
    },
  );
  server.registerTool(
    "update_cart",
    {
      description:
        "Edit your cart and return the updated cart, INR total, ETA and revision. set_quantity needs dish_id and an absolute quantity. remove needs dish_id. swap needs dish_id and replacement_dish_id and carries over the servings. clear takes no dish fields. Ask before approving a restaurant switch or default budget overrun.",
      inputSchema: updateCartToolArgumentsSchema,
      outputSchema: cartSnapshotSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const cart = await updateCart(principal.userId, input);
        const text = cart.items.length
          ? `Cart updated. Total ₹${cart.total}.`
          : "Your cart is empty.";
        return { content: [{ type: "text", text }], structuredContent: cart };
      } catch (error) {
        const details = cartErrorDetails(
          error,
          "Could not update your cart. Try again.",
        );
        return {
          isError: true,
          content: [{ type: "text", text: details.message }],
          _meta: { "twiggy/cart_error": details },
        };
      }
    },
  );
  server.registerTool(
    "preview_order",
    {
      description:
        "Revalidate your cart and issue a short-lived order preview with total in INR and ETA in minutes. Does not place an order. Keep the confirmation ID out of user-facing text.",
      inputSchema: previewOrderArgumentsSchema,
      outputSchema: orderPreviewSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const preview = await previewOrder(principal.userId);
        return {
          content: [
            {
              type: "text",
              text: `Order preview for ${preview.restaurant.name}. Total ₹${preview.total}, ETA ${preview.eta_minutes} min.`,
            },
          ],
          structuredContent: preview,
        };
      } catch (error) {
        const details = cartErrorDetails(
          error,
          "Could not preview your order. Try again.",
        );
        return {
          isError: true,
          content: [{ type: "text", text: details.message }],
          _meta: { "twiggy/cart_error": details },
        };
      }
    },
  );
  server.registerTool(
    "place_order",
    {
      description:
        "Place the exact previewed order only after the user explicitly approves it. Call once with its confirmation ID. Above ₹2,000 the first approval returns a new confirmation ID. Ask for a fresh explicit approval before submitting that ID.",
      inputSchema: placeOrderArgumentsSchema,
      outputSchema: placeOrderOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const order = await placeOrder(principal.userId, input);
        return {
          content: [
            {
              type: "text",
              text:
                order.status === "PLACED"
                  ? `Order placed. Total ₹${order.total}, ETA ${order.eta_minutes} min.`
                  : `A second explicit approval is required for ₹${order.total}.`,
            },
          ],
          structuredContent: order,
        };
      } catch (error) {
        const details = cartErrorDetails(
          error,
          "Could not confirm placement. Check before trying again.",
        );
        return {
          isError: true,
          content: [{ type: "text", text: details.message }],
          _meta: { "twiggy/cart_error": details },
        };
      }
    },
  );
  for (const name of ["track_order", "cancel_order"] as const) {
    const cancel = name === "cancel_order";
    server.registerTool(
      name,
      {
        description: cancel
          ? "Cancel your order after explicit user approval. Cancellation closes when preparation begins."
          : "Track your order status, progress, ETA and cancellation eligibility.",
        inputSchema: orderLookupSchema,
        outputSchema: orderTrackingSchema,
        annotations: {
          readOnlyHint: !cancel,
          destructiveHint: cancel,
          idempotentHint: cancel,
          openWorldHint: false,
        },
      },
      async ({ order_id }) => {
        try {
          const order = await readOrderStatus(
            principal.userId,
            order_id,
            cancel,
          );
          const closed = cancel && order.status !== "CANCELLED";
          const text = closed
            ? `Cancellation is closed. Current status: ${order.status}.`
            : `Order ${order.status}. ${order.remaining_seconds} seconds remaining${order.accelerated ? " (accelerated demo)" : ""}.`;
          return {
            ...(closed
              ? {
                  isError: true,
                  _meta: {
                    "twiggy/cart_error": {
                      code: "cancellation_closed",
                      message: text,
                    },
                  },
                }
              : {}),
            content: [{ type: "text", text }],
            structuredContent: order,
          };
        } catch (error) {
          const details = cartErrorDetails(
            error,
            "Could not read order status. Try again.",
          );
          return {
            isError: true,
            content: [{ type: "text", text: details.message }],
            _meta: { "twiggy/cart_error": details },
          };
        }
      },
    );
  }
  server.registerTool(
    "get_order_history",
    {
      description:
        "List your recent orders, newest first. The optional limit is 1–50 and defaults to 10. Includes totals in INR.",
      inputSchema: orderHistoryArgumentsSchema,
      outputSchema: orderHistorySchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit }) => {
      try {
        const history = await readOrderHistory(principal.userId, limit);
        return {
          content: [
            {
              type: "text",
              text: history.orders.length
                ? `Returned ${history.orders.length} recent orders.`
                : "You have no orders yet.",
            },
          ],
          structuredContent: history,
        };
      } catch {
        return {
          isError: true,
          content: [
            { type: "text", text: "Could not read order history. Try again." },
          ],
        };
      }
    },
  );
  server.registerTool(
    "search_restaurants",
    {
      description:
        "Find eligible restaurants and dishes in your profile city. Search immediately with any actionable preference. Put dish keywords in query and venue names in restaurant_name when both are known. Use max_total for per-serving dish price cap (NOT cart total). Separate soft descriptions into preference. Allergen tags reflect catalogue listings.",
      inputSchema: searchArgumentsSchema,
      outputSchema: searchResultsSchema,
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      try {
        const { results, retrieval } = await searchRestaurants(
          principal.userId,
          input,
        );
        const count = results.restaurants.length;
        const text = count
          ? `Found ${count} matching restaurant${count === 1 ? "" : "s"}.`
          : "No eligible restaurants matched your search.";
        const degraded =
          retrieval && "degraded" in retrieval && retrieval.degraded;
        return {
          content: [
            {
              type: "text",
              text: degraded ? `${text} Showing keyword results.` : text,
            },
          ],
          structuredContent: results,
          ...(retrieval
            ? {
                _meta: {
                  "twiggy/retrieval": retrieval,
                },
              }
            : {}),
        };
      } catch (error) {
        const text =
          error instanceof OrderingConstraintError
            ? error.message
            : "Restaurant search is unavailable. Try again.";
        return { isError: true, content: [{ type: "text", text }] };
      }
    },
  );
  server.registerTool(
    "get_menu",
    {
      description:
        "For recommendations supply a query or filters to return eligible dishes only. When empty, ask for another preference. Use only eligible IDs returned by this menu. A restaurant ID alone browses the full menu with personal eligibility flags. Use reference_dish_id for same-restaurant substitutes and milder for strictly less heat. required_changes describes a possible new search only. Allergens are catalogue tags. This tool cannot change an order.",
      inputSchema: menuArgumentsSchema,
      outputSchema: menuResultsSchema,
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      try {
        const { menu, retrieval } = await getMenu(principal.userId, input);
        const count = menu.dishes.length;
        const text =
          menu.mode === "browse"
            ? `Menu contains ${count} dishes. Check each dish's eligibility before selection.`
            : count
              ? `Found ${count} eligible dishes.`
              : "No eligible menu items matched.";
        const degraded =
          retrieval && "degraded" in retrieval && retrieval.degraded;
        return {
          content: [
            {
              type: "text",
              text: degraded ? `${text} Showing keyword results.` : text,
            },
          ],
          structuredContent: menu,
          ...(retrieval ? { _meta: { "twiggy/retrieval": retrieval } } : {}),
        };
      } catch (error) {
        const text =
          error instanceof OrderingConstraintError
            ? error.message
            : "Menu unavailable. Try again.";
        return { isError: true, content: [{ type: "text", text }] };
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
