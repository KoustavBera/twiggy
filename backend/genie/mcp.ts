import { createMCPClient } from "@ai-sdk/mcp";
import {
  cartSnapshotSchema,
  viewCartArgumentsSchema,
} from "../contracts/gate1";
import { menuArgumentsSchema, menuResultsSchema } from "../contracts/menu";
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
