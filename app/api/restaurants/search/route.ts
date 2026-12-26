import { verifyRequestIdentity } from "../../../../backend/auth/bearer";
import { authJson } from "../../../../backend/auth/http";
import { OrderingConstraintError } from "../../../../backend/commerce/checks";
import { searchRestaurants } from "../../../../backend/commerce/search";
import { searchArgumentsSchema } from "../../../../backend/contracts/search";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const auth = await verifyRequestIdentity(request);
    if (!auth.ok) {
      const response = authJson({ error: auth.error }, auth.status);
      return auth.applyCookies ? auth.applyCookies(response) : response;
    }
    const args = searchArgumentsSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!args.success) {
      return auth.identity.applyCookies(
        authJson({ error: "Invalid search filters" }, 400),
      );
    }
    const { results } = await searchRestaurants(
      auth.identity.userId,
      args.data,
    );
    return auth.identity.applyCookies(authJson(results, 200));
  } catch (error) {
    if (error instanceof OrderingConstraintError)
      return authJson({ error: error.message }, 422);
    return authJson({ error: "Restaurant search is unavailable" }, 503);
  }
}
