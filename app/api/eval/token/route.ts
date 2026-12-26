import { issueEvalToken } from "../../../../backend/auth/eval-token";
import { authJson } from "../../../../backend/auth/http";
import { evalTokenRequestSchema } from "../../../../backend/contracts/gate1";

export const runtime = "nodejs";

const profileSchema = evalTokenRequestSchema
  .pick({ diet: true, allergens: true, city: true, budget: true })
  .strip();

export async function POST(request: Request) {
  const input = profileSchema.safeParse(
    await request.json().catch(() => undefined),
  );
  if (!input.success) return authJson({ error: "Invalid eval profile" }, 400);
  try {
    return authJson(await issueEvalToken(input.data), 200);
  } catch {
    return authJson({ error: "Eval token unavailable" }, 503);
  }
}
