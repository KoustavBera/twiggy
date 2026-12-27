// Loaded only by the loopback browser smoke server.
import { readFileSync } from "node:fs";

const upstream = globalThis.fetch;
const authOrigin = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin;
const fixturePath = process.env.TWIGGY_TEST_OAUTH_FIXTURE;
if (!fixturePath) throw new Error("Missing browser smoke OAuth fixture path");

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== authOrigin || !url.pathname.startsWith("/auth/v1/")) {
    throw new Error("Unexpected outbound HTTP in the model-free browser test");
  }
  if (
    url.pathname === "/auth/v1/token" &&
    url.searchParams.get("grant_type") === "pkce"
  ) {
    const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
    const body =
      typeof init?.body === "string"
        ? JSON.parse(init.body)
        : await input.clone().json();
    if (body.auth_code !== fixture.code || !body.code_verifier) {
      return Response.json(
        { error: "Invalid test OAuth exchange" },
        { status: 400 },
      );
    }
    return Response.json(fixture.session);
  }
  return upstream(input, { ...init, redirect: "error" });
};
