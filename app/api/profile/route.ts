import { verifyRequestIdentity } from "../../../backend/auth/bearer";
import { authJson } from "../../../backend/auth/http";
import {
  readOrderingProfile,
  saveOrderingProfile,
} from "../../../backend/commerce/profile";
import { avatarPreferenceSchema } from "../../../backend/contracts/avatar";
import { orderingProfileSchema } from "../../../backend/contracts/profile";

const profileUpdateSchema = orderingProfileSchema.extend({
  avatar: avatarPreferenceSchema.optional(),
});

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
    const input = profileUpdateSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!input.success) {
      return auth.identity.applyCookies(
        authJson({ error: "Invalid ordering profile" }, 400),
      );
    }
    const { avatar, ...orderingProfile } = input.data;
    return auth.identity.applyCookies(
      authJson(
        {
          profile: await saveOrderingProfile(
            auth.identity.userId,
            orderingProfile,
            avatar,
          ),
        },
        200,
      ),
    );
  } catch {
    return authJson({ error: "Profile unavailable" }, 503);
  }
}
