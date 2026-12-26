import { verifyBearer } from "../../../backend/auth/bearer";
import { authJson } from "../../../backend/auth/http";
import {
  readOrderingProfile,
  saveOrderingProfile,
} from "../../../backend/commerce/profile";
import { orderingProfileSchema } from "../../../backend/contracts/profile";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const identity = await verifyBearer(request);
    if (!identity) return authJson({ error: "Unauthorized" }, 401);
    return authJson(
      { profile: await readOrderingProfile(identity.userId) },
      200,
    );
  } catch {
    return authJson({ error: "Profile unavailable" }, 503);
  }
}

export async function PUT(request: Request) {
  try {
    const identity = await verifyBearer(request);
    if (!identity) return authJson({ error: "Unauthorized" }, 401);
    const input = orderingProfileSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!input.success)
      return authJson({ error: "Invalid ordering profile" }, 400);
    return authJson(
      { profile: await saveOrderingProfile(identity.userId, input.data) },
      200,
    );
  } catch {
    return authJson({ error: "Profile unavailable" }, 503);
  }
}
