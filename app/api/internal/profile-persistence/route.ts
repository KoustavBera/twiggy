import { evalTokenRequestSchema } from "../../../../backend/contracts/gate1";
import { accessProbeProfile } from "../../../../backend/db/profile-persistence";
import type { OrderingProfile } from "../../../../backend/contracts/profile";

export const runtime = "nodejs";

function reply(body: object, status: number) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function probeCredential(request: Request) {
  return /^Bearer ([a-f0-9]{64})$/i.exec(
    request.headers.get("Authorization") ?? "",
  )?.[1];
}

async function profileResponse(credential: string, profile?: OrderingProfile) {
  try {
    const stored = await accessProbeProfile(credential, profile);
    if (!stored) return reply({ error: "Probe unavailable" }, 404);
    return reply({ profile: stored }, profile ? 201 : 200);
  } catch (error) {
    const cause = error instanceof Error && error.cause ? error.cause : error;
    const code =
      cause && typeof cause === "object" && "code" in cause
        ? cause.code
        : undefined;
    console.error("Profile persistence unavailable", {
      configured: Boolean(process.env.DATABASE_URL),
      code:
        typeof code === "string" && /^[A-Z0-9_]{2,30}$/.test(code)
          ? code
          : "UNCLASSIFIED",
    });
    return reply({ error: "Persistence check unavailable" }, 503);
  }
}

export async function GET(request: Request) {
  const credential = probeCredential(request);
  if (!credential) return reply({ error: "Probe credential required" }, 401);
  return profileResponse(credential);
}

export async function POST(request: Request) {
  const credential = probeCredential(request);
  if (!credential) return reply({ error: "Probe credential required" }, 401);

  const result = evalTokenRequestSchema
    .pick({ diet: true, allergens: true, city: true, budget: true })
    .strip()
    .safeParse(await request.json().catch(() => undefined));
  if (!result.success) return reply({ error: "Invalid profile" }, 400);
  return profileResponse(credential, result.data);
}
