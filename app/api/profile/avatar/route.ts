import { verifyRequestIdentity } from "../../../../backend/auth/bearer";
import { authJson } from "../../../../backend/auth/http";
import {
  readProfileWithAvatar,
  saveProfileAvatar,
} from "../../../../backend/commerce/profile";
import { avatarPreferenceSchema } from "../../../../backend/contracts/avatar";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const auth = await verifyRequestIdentity(request);
    if (!auth.ok) {
      const response = authJson({ error: auth.error }, auth.status);
      return auth.applyCookies ? auth.applyCookies(response) : response;
    }
    const { avatar } = await readProfileWithAvatar(auth.identity.userId);
    return auth.identity.applyCookies(authJson({ avatar }, 200));
  } catch {
    return authJson({ error: "Avatar unavailable" }, 503);
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await verifyRequestIdentity(request);
    if (!auth.ok) {
      const response = authJson({ error: auth.error }, auth.status);
      return auth.applyCookies ? auth.applyCookies(response) : response;
    }
    const input = avatarPreferenceSchema.safeParse(
      await request.json().catch(() => undefined),
    );
    if (!input.success) {
      return auth.identity.applyCookies(
        authJson({ error: "Invalid avatar selection" }, 400),
      );
    }
    const saved = await saveProfileAvatar(auth.identity.userId, input.data);
    if (!saved) {
      return auth.identity.applyCookies(
        authJson({ error: "Profile required before setting avatar" }, 404),
      );
    }
    return auth.identity.applyCookies(authJson({ avatar: saved }, 200));
  } catch {
    return authJson({ error: "Avatar unavailable" }, 503);
  }
}
