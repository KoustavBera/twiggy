import { verifyRequestIdentity } from "../../../backend/auth/bearer";
import { authJson } from "../../../backend/auth/http";
import {
  readOrderingProfile,
  saveOrderingProfile,
} from "../../../backend/commerce/profile";
import { orderingProfileSchema } from "../../../backend/contracts/profile";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const auth = await verifyRequestIdentity(request);
    if (!auth.ok) {
      const response = authJson({ error: auth.error }, auth.status);
      return auth.applyCookies ? auth.applyCookies(response) : response;
    }
    return auth.identity.applyCookies(
      authJson(
        { profile: await readOrderingProfile(auth.identity.userId) },
        200,
      ),
    );
  } catch {
    return authJson({ error: "Profile unavailable" }, 503);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await verifyRequestIdentity(request);
    if (!auth.ok) {
      const response = authJson({ error: auth.error }, auth.status);
      return auth.applyCookies ? auth.applyCookies(response) : response;
    }
    const input = orderingProfileSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!input.success) {
      return auth.identity.applyCookies(
        authJson({ error: "Invalid ordering profile" }, 400),
      );
    }
    return auth.identity.applyCookies(
      authJson(
        {
          profile: await saveOrderingProfile(auth.identity.userId, input.data),
        },
        200,
      ),
    );
  } catch {
    return authJson({ error: "Profile unavailable" }, 503);
  }
}
