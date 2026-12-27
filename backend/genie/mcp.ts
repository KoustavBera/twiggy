import { createMCPClient } from "@ai-sdk/mcp";
import {
  addToCartArgumentsSchema,
  updateCartToolArgumentsSchema,
} from "../contracts/cart";
import {
  cartSnapshotSchema,
  viewCartArgumentsSchema,
} from "../contracts/gate1";
import { menuArgumentsSchema, menuResultsSchema } from "../contracts/menu";
import {
  orderHistoryArgumentsSchema,
  orderHistorySchema,
  orderLookupSchema,
  orderTrackingSchema,
  placeOrderArgumentsSchema,
  placeOrderOutputSchema,
} from "../contracts/order";
import {
  orderPreviewSchema,
  previewOrderArgumentsSchema,
} from "../contracts/preview";
import {
  searchArgumentsSchema,
  searchResultsSchema,
} from "../contracts/search";

export const genieToolSchemas = {
  search_restaurants: {
    inputSchema: searchArgumentsSchema,
    outputSchema: searchResultsSchema,
  },
  get_menu: {
    inputSchema: menuArgumentsSchema,
    outputSchema: menuResultsSchema,
  },
  view_cart: {
    inputSchema: viewCartArgumentsSchema,
    outputSchema: cartSnapshotSchema,
  },
  add_to_cart: {
    inputSchema: addToCartArgumentsSchema,
    outputSchema: cartSnapshotSchema,
  },
  update_cart: {
    inputSchema: updateCartToolArgumentsSchema,
    outputSchema: cartSnapshotSchema,
  },
  preview_order: {
    inputSchema: previewOrderArgumentsSchema,
    outputSchema: orderPreviewSchema,
  },
  place_order: {
    inputSchema: placeOrderArgumentsSchema,
    outputSchema: placeOrderOutputSchema,
  },
  track_order: {
    inputSchema: orderLookupSchema,
    outputSchema: orderTrackingSchema,
  },
  cancel_order: {
    inputSchema: orderLookupSchema,
    outputSchema: orderTrackingSchema,
  },
  get_order_history: {
    inputSchema: orderHistoryArgumentsSchema,
    outputSchema: orderHistorySchema,
  },
};

export function connectGenieMcp(
  url: string,
  token: string,
  signal?: AbortSignal,
) {
  return createMCPClient({
    clientName: "twiggy-genie",
    maxRetries: 0,
    initializationOptions: { signal, timeout: 10_000 },
    transport: {
      type: "http",
      url,
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
    },
  });
}
