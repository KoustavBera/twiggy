import { z } from "zod";
import { evalTokenResponseSchema } from "../contracts/gate1";
import { createSupabaseRouteClient } from "./cookies";

const authInput = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(256),
});

export function authJson(body: object, status: number, headers?: HeadersInit) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Cache-Control", "no-store");
  return Response.json(body, { status, headers: responseHeaders });
}

export async function passwordAuth(
  request: Request,
  action: "signup" | "login",
) {
  const input = authInput.safeParse(
    await request.json().catch(() => undefined),
  );
  if (
    !input.success ||
    (action === "signup" && input.data.password.length < 8)
  ) {
    return authJson({ error: "Invalid email or password" }, 400);
  }
  try {
    const { supabase, applyCookies } = createSupabaseRouteClient(request);
    const { data, error } =
      action === "signup"
        ? await supabase.auth.signUp(input.data)
        : await supabase.auth.signInWithPassword(input.data);

    if (error) {
      if (error.status === 429)
        return authJson({ error: "Try again later" }, 429);
      if (!error.status || error.status >= 500) {
        return authJson({ error: "Authentication unavailable" }, 503);
      }
      return authJson(
        {
          error:
            action === "login"
              ? "Invalid email or password"
              : "Signup could not be completed",
        },
        action === "login" ? 401 : 400,
      );
    }

    if (action === "signup" && !data.session) {
      return authJson({ confirmation_required: true }, 202);
    }
    if (!data.session)
      return authJson({ error: "Authentication unavailable" }, 503);
    return applyCookies(
      authJson(
        evalTokenResponseSchema.parse({ token: data.session.access_token }),
        action === "signup" ? 201 : 200,
      ),
    );
  } catch {
    return authJson({ error: "Authentication unavailable" }, 503);
  }
}
