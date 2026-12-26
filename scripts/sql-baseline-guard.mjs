// Loaded by the local SQL baseline and routing checks.
import { appendFileSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const audit = process.env.TWIGGY_BASELINE_AUDIT;
if (!audit) {
  throw new Error("The search fetch guard requires audit output");
}

const configured = parseEnv(readFileSync(".env", "utf8"));
const authOrigin = new URL(
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? configured.NEXT_PUBLIC_SUPABASE_URL,
).origin;
const authPaths = new Set([
  "/auth/v1/user",
  "/auth/v1/token",
  "/auth/v1/admin/users",
]);
const fetchRequest = globalThis.fetch;
let injectTimeout = process.env.TWIGGY_FALLBACK_SMOKE === "1";

appendFileSync(audit, "guard-started\n");
globalThis.fetch = async function (input, init) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    process.env.RETRIEVAL_MODE === "hybrid" &&
    url.origin === "https://generativelanguage.googleapis.com" &&
    url.pathname === "/v1beta/models/gemini-embedding-001:embedContent" &&
    (init?.method ?? (input instanceof Request ? input.method : "GET")) ===
      "POST"
  ) {
    appendFileSync(audit, "embedding-fetch\n");
    if (injectTimeout) {
      injectTimeout = false;
      return new Promise((_, reject) => {
        const signal = init?.signal;
        if (!signal)
          return reject(new Error("Expected a Gemini request timeout"));
        const onAbort = () => {
          if (signal.reason?.name === "TimeoutError") {
            appendFileSync(audit, "embedding-timeout\n");
          }
          reject(signal.reason);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    const response = await fetchRequest(input, { ...init, redirect: "error" });
    if (response.ok && process.env.TWIGGY_FALLBACK_SMOKE === "1") {
      appendFileSync(audit, "embedding-ok\n");
    }
    return response;
  }
  if (url.origin !== authOrigin || !authPaths.has(url.pathname)) {
    appendFileSync(audit, "blocked-fetch\n");
    throw new Error("Unexpected outbound HTTP during the search check");
  }
  appendFileSync(audit, "auth-fetch\n");
  return fetchRequest(input, { ...init, redirect: "error" });
};
