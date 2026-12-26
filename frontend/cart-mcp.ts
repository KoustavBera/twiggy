import type { AddToCartArguments } from "../backend/contracts/cart";
import type { PlaceOrderArguments } from "../backend/contracts/order";

export class CartRequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export async function callCartTool(
  token: string,
  name: "view_cart" | "add_to_cart" | "preview_order" | "place_order",
  args: AddToCartArguments | PlaceOrderArguments | Record<string, never>,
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
  if (!response.ok)
    throw new CartRequestError("Could not reach your cart. Try again.");
  const { result } = await response.json();
  if (result?.isError) {
    const details = result._meta?.["twiggy/cart_error"];
    throw new CartRequestError(
      typeof details?.message === "string"
        ? details.message
        : "Could not update your cart.",
      typeof details?.code === "string" ? details.code : undefined,
    );
  }
  return result?.structuredContent as unknown;
}

export function cartTotalText(total: number) {
  return `Total ₹${total}`;
}
