import type {
  AddToCartArguments,
  UpdateCartArguments,
} from "../backend/contracts/cart";
import type { PlaceOrderArguments } from "../backend/contracts/order";

export type CartToolName =
  | "view_cart"
  | "add_to_cart"
  | "update_cart"
  | "preview_order"
  | "place_order"
  | "get_order_history"
  | "track_order";

export type CartToolArgs =
  | AddToCartArguments
  | UpdateCartArguments
  | { order_id: string }
  | { limit: number }
  | PlaceOrderArguments
  | Record<string, never>;

export class CartRequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function parseCartToolResponse(response: Response) {
  if (response.status === 401) {
    throw new CartRequestError(
      "Your session expired. Sign in again.",
      "unauthorized",
      401,
    );
  }
  if (!response.ok) {
    throw new CartRequestError(
      "Could not reach your cart. Try again.",
      undefined,
      response.status,
    );
  }
  const { result } = await response.json();
  if (result?.isError) {
    const details = result._meta?.["twiggy/cart_error"];
    throw new CartRequestError(
      typeof details?.message === "string"
        ? details.message
        : "Could not update your cart.",
      typeof details?.code === "string" ? details.code : undefined,
      response.status,
    );
  }
  return result?.structuredContent as unknown;
}

export async function callBrowserCartTool(
  name: CartToolName,
  args: CartToolArgs,
) {
  const response = await fetch("/api/mcp/call", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name, arguments: args }),
    signal: AbortSignal.timeout(15_000),
  });
  return parseCartToolResponse(response);
}

export async function callCartTool(
  token: string,
  name: CartToolName,
  args: CartToolArgs,
  endpoint: string | URL = "/mcp",
) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  return parseCartToolResponse(response);
}

export function cartTotalText(total: number) {
  return `Total ₹${total}`;
}
