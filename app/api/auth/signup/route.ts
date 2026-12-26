import { passwordAuth } from "../../../../backend/auth/http";

export const runtime = "nodejs";

export function POST(request: Request) {
  return passwordAuth(request, "signup");
}
