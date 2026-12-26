import { verifyBearer } from "../../../../backend/auth/bearer";
import { authJson } from "../../../../backend/auth/http";
import { OrderingConstraintError } from "../../../../backend/commerce/checks";
import { searchRestaurants } from "../../../../backend/commerce/search";
import { searchArgumentsSchema } from "../../../../backend/contracts/search";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const identity = await verifyBearer(request);
    if (!identity) return authJson({ error: "Unauthorized" }, 401);
    const args = searchArgumentsSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!args.success)
      return authJson({ error: "Invalid search filters" }, 400);
    const { results } = await searchRestaurants(identity.userId, args.data);
    return authJson(results, 200);
  } catch (error) {
    if (error instanceof OrderingConstraintError)
      return authJson({ error: error.message }, 422);
    return authJson({ error: "Restaurant search is unavailable" }, 503);
  }
}
