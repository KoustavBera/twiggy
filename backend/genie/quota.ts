import { z } from "zod";

const resetDurationSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[0-9a-zA-Z.\s:_-]+$/);

export const groqQuotaSchema = z.strictObject({
  remainingRequests: z.int().nonnegative().nullable(),
  limitRequests: z.int().positive().nullable(),
  resetRequests: resetDurationSchema.nullable(),
  remainingTokens: z.int().nonnegative().nullable(),
  limitTokens: z.int().positive().nullable(),
  resetTokens: resetDurationSchema.nullable(),
  updatedAt: z.iso.datetime(),
  retryAfterSeconds: z.int().nonnegative().optional(),
});

export type GroqQuota = z.output<typeof groqQuotaSchema>;

function readHeader(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function parseIntHeader(
  headers: Record<string, string> | undefined,
  name: string,
  min: number,
): number | null {
  const raw = readHeader(headers, name);
  if (raw === undefined || raw.trim() === "") return null;
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value) || value < min) return null;
  return value;
}

function parseResetHeader(
  headers: Record<string, string> | undefined,
  name: string,
): string | null {
  const raw = readHeader(headers, name);
  if (!raw) return null;
  const parsed = resetDurationSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function resetTimeMs(duration: string | null): number {
  const match =
    /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(
      duration ?? "",
    );
  if (!match) return 0;
  const [, hours = "0", minutes = "0", seconds = "0", milliseconds = "0"] =
    match;
  const waitMs = Math.ceil(
    Number(hours) * 3_600_000 +
      Number(minutes) * 60_000 +
      Number(seconds) * 1_000 +
      Number(milliseconds),
  );
  return Number.isSafeInteger(waitMs + Date.now()) ? waitMs : 0;
}

function depletedQuotaWaitMs(
  quota: Pick<
    GroqQuota,
    "remainingRequests" | "remainingTokens" | "resetRequests" | "resetTokens"
  >,
): number {
  return Math.max(
    quota.remainingRequests === 0 ? resetTimeMs(quota.resetRequests) : 0,
    quota.remainingTokens === 0 ? resetTimeMs(quota.resetTokens) : 0,
  );
}

export function groqQuotaWaitMs(quota: GroqQuota): number {
  return quota.retryAfterSeconds === undefined
    ? depletedQuotaWaitMs(quota)
    : quota.retryAfterSeconds * 1_000;
}

/**
 * Extracts Groq operational rate-limit headers from a Genie LLM response.
 * Only request/token quota metadata is captured — never billing secrets or keys.
 */
export function parseGroqQuota(
  headers: Record<string, string> | undefined,
  now: Date = new Date(),
  rateLimited = false,
): GroqQuota | null {
  const retryAfter = parseIntHeader(headers, "retry-after", 0);
  const remainingRequests = parseIntHeader(
    headers,
    "x-ratelimit-remaining-requests",
    0,
  );
  const limitRequests = parseIntHeader(
    headers,
    "x-ratelimit-limit-requests",
    1,
  );
  const resetRequests = parseResetHeader(headers, "x-ratelimit-reset-requests");
  const remainingTokens = parseIntHeader(
    headers,
    "x-ratelimit-remaining-tokens",
    0,
  );
  const limitTokens = parseIntHeader(headers, "x-ratelimit-limit-tokens", 1);
  const resetTokens = parseResetHeader(headers, "x-ratelimit-reset-tokens");

  const depletedWaitMs = depletedQuotaWaitMs({
    remainingRequests,
    remainingTokens,
    resetRequests,
    resetTokens,
  });
  const retryAfterSeconds = rateLimited
    ? retryAfter !== null &&
      Number.isSafeInteger(now.getTime() + retryAfter * 1000)
      ? retryAfter
      : Math.ceil(depletedWaitMs / 1000) || 5
    : undefined;

  if (
    retryAfterSeconds === undefined &&
    remainingRequests === null &&
    limitRequests === null &&
    remainingTokens === null &&
    limitTokens === null
  ) {
    return null;
  }

  return {
    remainingRequests,
    limitRequests,
    resetRequests,
    remainingTokens,
    limitTokens,
    resetTokens,
    updatedAt: now.toISOString(),
    ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
  };
}
