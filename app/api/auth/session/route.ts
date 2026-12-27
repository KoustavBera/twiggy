import { verifyRequestIdentity } from "../../../../backend/auth/bearer";
import { authJson } from "../../../../backend/auth/http";
import { readProfileWithAvatar } from "../../../../backend/commerce/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const result = await verifyRequestIdentity(request);
    if (!result.ok) {
      if (result.status === 403) {
        return authJson({ error: result.error }, 403);
      }
      const response = authJson({ authenticated: false }, 200);
      return result.applyCookies ? result.applyCookies(response) : response;
    }

    const { profile, avatar } = await readProfileWithAvatar(
      result.identity.userId,
    );
    return result.identity.applyCookies(
      authJson(
        {
          authenticated: true,
          user: {
            id: result.identity.userId,
            email: result.identity.email,
            avatarUrl: result.identity.avatarUrl,
          },
          profile,
          avatar,
        },
        200,
      ),
    );
  } catch {
    return authJson({ error: "Session unavailable" }, 503);
  }
}
