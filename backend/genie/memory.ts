import { createHash } from "node:crypto";
import { MemoryClient, type Memory } from "mem0ai";
import { z } from "zod";
import type { SearchArguments } from "../contracts/search";

const DEFAULT_MEMORY_TIMEOUT_MS = 4_000;
const MEMORY_TOP_K = 5;
const MEMORY_KIND = "taste_v1";

/**
 * Only soft ranking hints are persisted or reapplied from Mem0.
 * Hard constraints (diet, allergens, budgets, min/max heat, dish_type) stay in
 * the commerce profile or current thread and are never stored in Mem0.
 */
export const tastePreferenceSchema = z
  .strictObject({
    preferred_spice: z
      .int()
      .min(0)
      .max(5)
      .optional()
      .describe("Soft spice preference (0-5) used only for ranking."),
    preference: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe("Short soft taste description (no budgets, diets, allergens, or PII)."),
  })
  .refine(
    (value) =>
      value.preferred_spice !== undefined || value.preference !== undefined,
    "At least one soft taste preference is required",
  );

export type TastePreference = z.output<typeof tastePreferenceSchema>;

export type MemoryOpStatus =
  | "saved"
  | "recalled"
  | "empty"
  | "unavailable"
  | "timeout"
  | "skipped"
  | "rejected";

export type MemoryTrace = {
  op: "save" | "recall";
  status: MemoryOpStatus;
  count: number;
  applied: Array<"preferred_spice" | "preference">;
  durationMs: number;
};

export type MemorySaveResult =
  | { ok: true; ids: string[]; trace: MemoryTrace }
  | {
      ok: false;
      reason: "disabled" | "timeout" | "unconfirmed" | "error";
      trace: MemoryTrace;
    };

export type MemoryRecallResult = {
  ok: boolean;
  hints: TastePreference[];
  trace: MemoryTrace;
};

export interface GenieMemory {
  saveTaste(
    userId: string,
    taste: TastePreference,
    signal: AbortSignal,
  ): Promise<MemorySaveResult>;
  recallTastes(
    userId: string,
    query: string,
    signal: AbortSignal,
  ): Promise<MemoryRecallResult>;
}

export function genieMemoryUserId(userId: string) {
  return (
    "tgm_" +
    createHash("sha256")
      .update("twiggy-genie-mem0:v1:")
      .update(userId)
      .digest("hex")
      .slice(0, 32)
  );
}

function renderTaste(taste: TastePreference) {
  const parts: string[] = [];
  if (taste.preferred_spice !== undefined) {
    parts.push(`prefers spice level ${taste.preferred_spice} out of 5`);
  }
  if (taste.preference) {
    parts.push(`prefers ${taste.preference}`);
  }
  return `User ${parts.join(" and ")}.`;
}

const storedMetadataSchema = z.object({
  kind: z.literal(MEMORY_KIND),
  preferredSpice: z.int().min(0).max(5).optional(),
  preferred_spice: z.int().min(0).max(5).optional(),
  preference: z.string().trim().min(1).max(120).optional(),
});

function parseStoredTaste(memory: Memory): TastePreference | null {
  const parsed = storedMetadataSchema.safeParse(memory.metadata);
  if (!parsed.success) return null;
  const preferred_spice =
    parsed.data.preferredSpice ?? parsed.data.preferred_spice;
  const preference = parsed.data.preference;
  const taste = tastePreferenceSchema.safeParse({
    ...(preferred_spice === undefined ? {} : { preferred_spice }),
    ...(preference === undefined ? {} : { preference }),
  });
  return taste.success ? taste.data : null;
}

/**
 * Extract only durable soft preferences compatible with the current turn's
 * explicit search filters. Explicit instructions always win.
 */
export function applyMemoryHints(
  filters: SearchArguments,
  hints: TastePreference[],
): {
  filters: SearchArguments;
  applied: Array<"preferred_spice" | "preference">;
} {
  const next: SearchArguments = { ...filters };
  const applied = new Set<"preferred_spice" | "preference">();

  for (const hint of hints) {
    if (
      hint.preferred_spice !== undefined &&
      next.preferred_spice === undefined &&
      hint.preferred_spice >= (next.min_spice ?? 0) &&
      hint.preferred_spice <= (next.max_spice ?? 5)
    ) {
      next.preferred_spice = hint.preferred_spice;
      applied.add("preferred_spice");
    }
    if (
      hint.preference !== undefined &&
      next.preference === undefined &&
      next.query === undefined &&
      next.restaurant_name === undefined
    ) {
      next.preference = hint.preference;
      applied.add("preference");
    }
  }

  return { filters: next, applied: [...applied] };
}

function isAbortError(error: unknown) {
  return (
    (error instanceof Error && error.name === "AbortError") ||
    (error instanceof DOMException && error.name === "TimeoutError")
  );
}

async function withTimeout<T>(
  work: () => Promise<T>,
  timeoutMs: number,
  parentSignal: AbortSignal,
): Promise<T> {
  if (parentSignal.aborted) {
    throw parentSignal.reason ?? new DOMException("Aborted", "AbortError");
  }
  const timer = new AbortController();
  const handle = setTimeout(
    () => timer.abort(new DOMException("Memory timeout", "TimeoutError")),
    timeoutMs,
  );
  const onParentAbort = () => timer.abort(parentSignal.reason);
  parentSignal.addEventListener("abort", onParentAbort, { once: true });
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer.signal.addEventListener(
          "abort",
          () => reject(timer.signal.reason),
          { once: true },
        );
      }),
    ]);
  } finally {
    clearTimeout(handle);
    parentSignal.removeEventListener("abort", onParentAbort);
  }
}

export type Mem0LikeClient = Pick<MemoryClient, "add" | "search">;

export function createDisabledGenieMemory(): GenieMemory {
  return {
    async saveTaste() {
      return {
        ok: false,
        reason: "disabled",
        trace: {
          op: "save",
          status: "unavailable",
          count: 0,
          applied: [],
          durationMs: 0,
        },
      };
    },
    async recallTastes() {
      return {
        ok: false,
        hints: [],
        trace: {
          op: "recall",
          status: "unavailable",
          count: 0,
          applied: [],
          durationMs: 0,
        },
      };
    },
  };
}

export function createGenieMemory(
  client: Mem0LikeClient,
  options: { timeoutMs?: number } = {},
): GenieMemory {
  const timeoutMs = options.timeoutMs ?? DEFAULT_MEMORY_TIMEOUT_MS;

  return {
    async saveTaste(userId, rawTaste, signal) {
      const start = performance.now();
      const taste = tastePreferenceSchema.parse(rawTaste);
      const memoryUserId = genieMemoryUserId(userId);
      try {
        const response = await withTimeout(
          () =>
            client.add([{ role: "user", content: renderTaste(taste) }], {
              userId: memoryUserId,
              infer: false,
              metadata: {
                kind: MEMORY_KIND,
                ...(taste.preferred_spice === undefined
                  ? {}
                  : { preferredSpice: taste.preferred_spice }),
                ...(taste.preference === undefined
                  ? {}
                  : { preference: taste.preference }),
              },
            }),
          timeoutMs,
          signal,
        );
        const rawEntries = Array.isArray(response)
          ? response
          : response &&
              typeof response === "object" &&
              "results" in response &&
              Array.isArray((response as { results?: unknown }).results)
            ? (response as { results: Array<{ id?: unknown }> }).results
            : [];
        const statusField =
          !Array.isArray(response) &&
          response &&
          typeof response === "object" &&
          "status" in response
            ? (response as { status?: unknown }).status
            : undefined;
        const confirmedStatus =
          statusField === undefined || statusField === "SUCCEEDED";
        const ids = confirmedStatus
          ? rawEntries
              .map((entry) => entry?.id)
              .filter(
                (id): id is string => typeof id === "string" && id.length > 0,
              )
          : [];
        const durationMs = Math.round(performance.now() - start);
        if (!ids.length) {
          return {
            ok: false,
            reason: "unconfirmed",
            trace: {
              op: "save",
              status: "unavailable",
              count: 0,
              applied: [],
              durationMs,
            },
          };
        }
        return {
          ok: true,
          ids,
          trace: {
            op: "save",
            status: "saved",
            count: ids.length,
            applied: [
              ...(taste.preferred_spice === undefined
                ? []
                : (["preferred_spice"] as const)),
              ...(taste.preference === undefined
                ? []
                : (["preference"] as const)),
            ],
            durationMs,
          },
        };
      } catch (error) {
        const durationMs = Math.round(performance.now() - start);
        const timedOut = isAbortError(error) && !signal.aborted;
        return {
          ok: false,
          reason: timedOut ? "timeout" : "error",
          trace: {
            op: "save",
            status: timedOut ? "timeout" : "unavailable",
            count: 0,
            applied: [],
            durationMs,
          },
        };
      }
    },

    async recallTastes(userId, query, signal) {
      const start = performance.now();
      const memoryUserId = genieMemoryUserId(userId);
      try {
        const response = await withTimeout(
          () =>
            client.search(query.trim().slice(0, 160) || "food taste preference", {
              filters: { user_id: memoryUserId },
              topK: MEMORY_TOP_K,
            }),
          timeoutMs,
          signal,
        );
        const rawResults = Array.isArray(response?.results)
          ? response.results
          : [];
        const hints = rawResults.flatMap((memory) => {
          const parsed = parseStoredTaste(memory);
          return parsed ? [parsed] : [];
        });
        const durationMs = Math.round(performance.now() - start);
        return {
          ok: true,
          hints,
          trace: {
            op: "recall",
            status: hints.length ? "recalled" : "empty",
            count: hints.length,
            applied: [],
            durationMs,
          },
        };
      } catch (error) {
        const durationMs = Math.round(performance.now() - start);
        const timedOut = isAbortError(error) && !signal.aborted;
        return {
          ok: false,
          hints: [],
          trace: {
            op: "recall",
            status: timedOut ? "timeout" : "unavailable",
            count: 0,
            applied: [],
            durationMs,
          },
        };
      }
    },
  };
}

let cachedKey: string | undefined;
let cachedClient: MemoryClient | undefined;

export function openGenieMemory(
  apiKey: string | undefined = process.env.MEM0_API_KEY,
): GenieMemory {
  const key = apiKey?.trim();
  if (!key) return createDisabledGenieMemory();
  if (cachedKey !== key || !cachedClient) {
    cachedKey = key;
    cachedClient = new MemoryClient({ apiKey: key });
  }
  return createGenieMemory(cachedClient);
}

/**
 * Helper for scripts and tests to delete only a specific synthetic user's memories.
 */
export async function deleteGenieUserMemories(
  userId: string,
  apiKey: string | undefined = process.env.MEM0_API_KEY,
) {
  const key = apiKey?.trim();
  if (!key) return;
  const client = new MemoryClient({ apiKey: key });
  await client.deleteAll({ userId: genieMemoryUserId(userId) });
}
