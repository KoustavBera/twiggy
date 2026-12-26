import { issueEvalToken } from "../../../../backend/auth/eval-token";
import { authJson } from "../../../../backend/auth/http";
import { evalOrderingProfileSchema } from "../../../../backend/contracts/profile";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const input = evalOrderingProfileSchema.safeParse(
    await request.json().catch(() => undefined),
  );
  if (!input.success) return authJson({ error: "Invalid eval profile" }, 400);
  try {
    return authJson(await issueEvalToken(input.data), 200);
  } catch {
    return authJson({ error: "Eval token unavailable" }, 503);
  }
}
