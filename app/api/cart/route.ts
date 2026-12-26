import { verifyBearer } from "../../../backend/auth/bearer";
import { authJson } from "../../../backend/auth/http";
import {
  addToCart,
  cartErrorDetails,
  readCart,
} from "../../../backend/commerce/cart";
import { addToCartArgumentsSchema } from "../../../backend/contracts/cart";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const principal = await verifyBearer(request);
    if (!principal) return authJson({ error: "Unauthorized" }, 401);
    return authJson(await readCart(principal.userId), 200);
  } catch (error) {
    const details = cartErrorDetails(error, "Could not read your cart");
    return authJson(details, details.code === "cart_unavailable" ? 503 : 422);
  }
}

export async function POST(request: Request) {
  try {
    const principal = await verifyBearer(request);
    if (!principal) return authJson({ error: "Unauthorized" }, 401);
    const args = addToCartArgumentsSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!args.success)
      return authJson({ error: "Invalid cart arguments" }, 400);
    return authJson(await addToCart(principal.userId, args.data), 200);
  } catch (error) {
    const details = cartErrorDetails(error, "Could not update your cart");
    const status =
      details.code === "idempotency_conflict"
        ? 409
        : details.code === "cart_unavailable"
          ? 503
          : 422;
    return authJson(details, status);
  }
}
