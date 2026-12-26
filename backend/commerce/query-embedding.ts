import { z } from "zod";
import { embeddingModel, embeddingVectorSchema } from "../contracts/embedding";

const GEMINI_API_BASE =
  "https://generativelanguage.googleapis.com/v1beta/models";
const BATCH_LIMIT = 100;
const BATCH_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [15_000, 30_000, 65_000, 65_000];

export type EmbeddingTaskType = "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT";

const embedResponseSchema = z.object({
  embedding: z.object({ values: embeddingVectorSchema }),
});

const batchEmbedResponseSchema = z.object({
  embeddings: z.array(z.object({ values: embeddingVectorSchema })),
});

export function normalizeVector(values: number[]): number[] {
  const norm = Math.hypot(...values);
  if (!Number.isFinite(norm) || norm === 0) {
    throw new Error("Cosine distance requires a nonzero vector");
  }
  return values.map((value) => value / norm);
}

function resolveApiKey(apiKey?: string): string {
  const key = (apiKey ?? process.env.GEMINI_API_KEY ?? "").trim();
  if (!key) throw new Error("GEMINI_API_KEY is not configured");
  return key;
}

async function readSafeApiError(response: Response): Promise<{
  message: string;
  body: string;
}> {
  const body = await response.text().catch(() => "");
  let detail = "";
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === "string") {
      detail = parsed.error.message.replace(/\s+/g, " ").trim().slice(0, 180);
    }
  } catch {
    detail = "";
  }
  const message = detail
    ? `Gemini embedding request failed (${response.status}): ${detail}`
    : `Gemini embedding request failed (${response.status})`;
  return { message, body };
}

function parseRetryDelayMs(
  body: string,
  response: Response,
  fallbackMs: number,
) {
  const header = response.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.ceil(seconds * 1000) + 1000, 90_000);
    }
  }
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  if (match) {
    return Math.min(Math.ceil(Number(match[1]) * 1000) + 1000, 90_000);
  }
  return fallbackMs;
}

async function postBatch(
  url: string,
  key: string,
  body: string,
  onRetry?: (info: {
    status: number;
    waitSeconds: number;
    attempt: number;
    maxAttempts: number;
  }) => void,
) {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
      body,
      signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
    });
    if (response.ok) return response;
    const { message, body: errorBody } = await readSafeApiError(response);
    const isDailyQuota =
      response.status === 429 && /PerDay|daily/i.test(errorBody);
    if (isDailyQuota) {
      throw new Error(`${message} (daily quota reached — try again later)`);
    }
    if (
      (response.status === 429 || response.status === 503) &&
      attempt < RETRY_DELAYS_MS.length
    ) {
      const waitMs = parseRetryDelayMs(
        errorBody,
        response,
        RETRY_DELAYS_MS[attempt],
      );
      onRetry?.({
        status: response.status,
        waitSeconds: Math.ceil(waitMs / 1000),
        attempt: attempt + 1,
        maxAttempts: RETRY_DELAYS_MS.length,
      });
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }
    throw new Error(message);
  }
  throw new Error("Gemini embedding request failed after retries");
}

export async function encodeTexts(
  texts: string[],
  taskType: EmbeddingTaskType = "RETRIEVAL_DOCUMENT",
  options: {
    apiKey?: string;
    onProgress?: (done: number, total: number) => void;
    onRetry?: (info: {
      status: number;
      waitSeconds: number;
      attempt: number;
      maxAttempts: number;
    }) => void;
  } = {},
): Promise<number[][]> {
  if (!texts.length) return [];
  const key = resolveApiKey(options.apiKey);
  const url = `${GEMINI_API_BASE}/${embeddingModel.id}:batchEmbedContents`;
  const vectors: number[][] = [];
  for (let offset = 0; offset < texts.length; offset += BATCH_LIMIT) {
    const slice = texts.slice(offset, offset + BATCH_LIMIT);
    const response = await postBatch(
      url,
      key,
      JSON.stringify({
        requests: slice.map((text) => ({
          model: `models/${embeddingModel.id}`,
          content: { parts: [{ text }] },
          taskType,
          outputDimensionality: embeddingModel.dimensions,
        })),
      }),
      options.onRetry,
    );
    const parsed = batchEmbedResponseSchema.parse(await response.json());
    if (parsed.embeddings.length !== slice.length) {
      throw new Error("Gemini embedding count mismatch");
    }
    for (const item of parsed.embeddings) {
      vectors.push(normalizeVector(item.values));
    }
    options.onProgress?.(vectors.length, texts.length);
  }
  return vectors;
}

export async function encodeQuery(
  query: string,
  options: { apiKey?: string } = {},
): Promise<number[]> {
  const key = resolveApiKey(options.apiKey);
  const url = `${GEMINI_API_BASE}/${embeddingModel.id}:embedContent`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": key,
    },
    body: JSON.stringify({
      model: `models/${embeddingModel.id}`,
      content: { parts: [{ text: query }] },
      taskType: "RETRIEVAL_QUERY",
      outputDimensionality: embeddingModel.dimensions,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Gemini embedding request failed (${response.status})`);
  }
  const parsed = embedResponseSchema.parse(await response.json());
  return normalizeVector(parsed.embedding.values);
}
