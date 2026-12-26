export type QueryEmbeddingResult = {
  vector: number[] | null;
  cache: "hit" | "miss" | "coalesced";
  embedding_calls: 0 | 1;
};

export type QueryEmbeddingCacheOptions = {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
};

function normalizeQuery(text: string): string {
  return text
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .normalize("NFC");
}

export function createQueryEmbeddingCache(
  encode: (text: string) => Promise<number[]>,
  options: QueryEmbeddingCacheOptions = {},
) {
  const ttlMs = options.ttlMs ?? 5 * 60 * 1000;
  const maxEntries = options.maxEntries ?? 256;
  const now = options.now ?? (() => Date.now());
  const entries = new Map<string, { vector: number[]; expiresAt: number }>();
  const inFlight = new Map<string, Promise<number[] | null>>();

  function remember(key: string, vector: number[]) {
    if (entries.has(key)) entries.delete(key);
    while (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    if (maxEntries > 0) {
      entries.set(key, { vector, expiresAt: now() + ttlMs });
    }
  }

  return async function lookup(
    text: string,
    modelVersion: string,
  ): Promise<QueryEmbeddingResult> {
    const normalized = normalizeQuery(text);
    const key = `${modelVersion}\0${normalized}`;
    const existing = entries.get(key);
    if (existing) {
      if (existing.expiresAt > now()) {
        entries.delete(key);
        entries.set(key, existing);
        return { vector: existing.vector, cache: "hit", embedding_calls: 0 };
      }
      entries.delete(key);
    }

    const pending = inFlight.get(key);
    if (pending) {
      return {
        vector: await pending,
        cache: "coalesced",
        embedding_calls: 0,
      };
    }

    const request = Promise.resolve()
      .then(() => encode(normalized))
      .then((vector) => {
        remember(key, vector);
        return vector;
      })
      .catch(() => null)
      .finally(() => {
        inFlight.delete(key);
      });
    inFlight.set(key, request);

    return {
      vector: await request,
      cache: "miss",
      embedding_calls: 1,
    };
  };
}
