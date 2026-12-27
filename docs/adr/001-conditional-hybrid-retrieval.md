# 001 · Conditional hybrid retrieval for search_restaurants

**Accepted design.** The [product brief](../idea.md) defines the client experience. [Gate 2](../roadmap.md#gate-2--first-conversational-order-m1m6) delivers working hybrid search and a reproducible SQL baseline. Gate 4 optimizes both retrieval quality and cost against the [benchmark protocol](../roadmap.md#benchmark-protocol).

Use server configuration to select `RETRIEVAL_MODE=sql` or `RETRIEVAL_MODE=hybrid` behind the same API and MCP contracts. SQL mode never requires embeddings. Hybrid mode must demonstrate a real eligible vector match through deployed MCP. Record fallback separately so a provider outage cannot pass that check. Use deterministic fixtures for offline tests.

## Gate 2.4b model and storage

- Use [`sentence-transformers/all-MiniLM-L6-v2`](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) at Hub revision `1110a243fdf4706b3f48f1d95db1a4f5529b4d41`. Encode queries and trusted catalogue fields with the same model and normalized 384-dimensional outputs. MiniLM uses ordinary input text without E5 prefixes. The pilot covers English and food names. Hinglish quality still needs evaluation.
- Store vectors in Supabase pgvector as `extensions.vector(384)` in `twiggy_private.dish_embeddings`. Keep one row per original dish ID and model version, plus the input hash for change detection. The table has RLS and a foreign key to the dish. Start with exact cosine distance for the 3,000-dish catalogue. Evaluate an approximate index only if Gate 4 measurements warrant it.
- Treat the model revision, encoding template and inference runtime as part of the indexing version. Do not mix vectors from different configurations. Keep profile data, addresses and restaurant descriptions out of embedding inputs.
- The local CPU pilot used cached weights with Sentence Transformers 5.7.0. For “crispy south indian masala dosa”, the score was 0.571 for Mysore Masala Dosa and 0.469 for Chettinad Chicken. Supabase pgvector 0.8.2 returned those dishes in the same order and the transaction rolled back both pilot rows. Run `node --import tsx scripts/dish-vector-smoke.ts` for the reproducible storage check. Pass a JSON file with `query`, `first` and `second` MiniLM vectors to replay the real-model check. This pilot covers two dishes.
- Hosted Hugging Face returned HTTP 402 and requested billing verification or prepaid credits. Switched the active embedding provider to Google Gemini `gemini-embedding-001` (`outputDimensionality: 384`, L2-normalized, `taskType: RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`) using `GEMINI_API_KEY` over HTTPS so the same 384-dimensional `extensions.vector(384)` column works both locally and on Vercel without requiring a credit card. Indexing uses version `gemini-embedding-001:v1beta:gemini-api-384:dish-v1` (kept separate from the earlier MiniLM rows). SQL mode still has no embedding dependency.

### Gate 2.4c catalogue indexing

The `dish-v1` template combines dish name, cuisine, veg type, Jain-friendly flag and spice level. Price, availability, allergen tags and restaurant prose stay outside the embedding text. SQL enforces eligibility on each search. The encoder groups identical texts for CPU inference, then stores a vector under every original dish ID. SHA-256 of the text identifies content changes. The model ID, pinned revision, Sentence Transformers runtime and template version identify the vector space. A new version creates a separate set of rows.

The indexer takes a transaction-scoped advisory lock and rechecks hashes before writing batches. Verification runs before commit. See the [setup and verification commands](../../README.md#local-minilm-catalogue-indexing).

Select initial fusion weights during hybrid integration and record them before tuning.

### Gate 2.4d query routing

Hybrid mode classifies the query before retrieval. The router normalizes case, accents and punctuation with the keyword tokenizer. It protects dish, restaurant and cuisine phrases from the full source catalogue, so an empty eligible result cannot change the route. Missing query text selects filter-only. Catalogue labels, ordinary keywords, negated requests and unrecognized text select exact. The initial descriptive vocabulary is comforting, cozy, filling, hearty, light and refreshing. A descriptive query selects semantic when only request framing remains. Named phrases and other remaining terms select mixed and are retained as required keywords. Structured constraints apply on all routes.

The MCP result includes the hybrid route and actual retrieval source in `_meta["twiggy/retrieval"]`. Gate 2.4e connects semantic and mixed routes to pgvector. The server requests a compatible Gemini query embedding on a cache miss while SQL loads eligible dishes. Mixed searches require whole-word dish terms. Full restaurant and multiword cuisine phrases can match their corresponding fields. PostgreSQL ranks matching dish IDs by cosine distance against the pinned index version.

Fuse up to 30 keyword and 30 vector candidates by dish ID using equal-weight reciprocal rank fusion with rank constant 60. Break score ties by restaurant ID and dish ID. The MCP metadata reports `source: hybrid` when the vector list contributes. The result falls back to keywords with a degradation signal if query encoding or lookup fails or the index supplies no vectors for eligible candidates. Run `npm run check:search-routing` against a seeded, indexed Twiggy database with `GEMINI_API_KEY` configured.

### Gate 2.4f query embedding cache

A server instance retains up to 256 query vectors for five minutes from encoding and evicts the least recently used entry when full. Keys combine the active catalogue index version with NFC-normalized, lowercase query text and collapsed whitespace. Concurrent misses for the same key share the encoder request. Failed requests are discarded. Each call still loads the current ordering profile and queries eligible rows with its own constraints.

MCP retrieval metadata reports `cache` as `miss`, `hit` or `coalesced`, and `embedding_calls` as 1 or 0. These fields count encoder work initiated by that request. The guarded MCP check independently counts HTTPS calls to the Gemini embedding endpoint. Cache scope is per server instance, so Vercel cold starts and different instances can each have a miss.

### Gate 2.4g fallback verification

Run `npm run check:search-fallback` against the seeded Twiggy project with `GEMINI_API_KEY` configured. A loopback test server runs the same authenticated MCP handlers and selects a verified empty index version only in that process. The first Gemini call reaches the request timeout in the test fetch guard. The next call obtains a real Gemini vector and pgvector returns no rows for the selected version. The third call reuses that vector and still reports degraded retrieval.

The check compares each result with a nonempty, constrained exact SQL reference. It requires `source: sql`, `degraded: true`, a visible keyword-results message and the same output schema. It checks the seeded test cart after every failure and reports degraded responses separately from hybrid successes. The test removes the temporary account and never writes to the vector index.

Exact catalogue requests benefit from predictable keyword matches. Descriptive requests may express preferences that never appear in dish names. Use one MCP search tool with structured filters and optional query text. Route inside the shared search service so all clients benefit without an extra LLM decision.

1. Resolve profile and request constraints. Use SQL to establish eligibility for both retrieval paths. Classify normalized text with deterministic catalogue and descriptive-term rules. Exact and filter-only queries skip embeddings, including when the result is empty.
2. For descriptive or mixed requests, run keyword retrieval and query embedding lookup concurrently. Precompute dish embeddings from trusted fields and refresh changed records. Cache only query vectors by normalized text and embedding model version with bounded retention. Reapply each caller's constraints on every search.
3. Once the query vector and eligibility constraints are available, retrieve similar eligible dishes. Merge keyword and vector hits by original dish ID, apply weighted preferences and use stable tie-breaking. Keep explicit item requirements intact. Similarity cannot establish ingredients, nutritional values or allergen safety.
4. Return compact ranked restaurant groups with matching dish facts. Separate verified alternatives from eligible results. If semantic retrieval fails, fall back to keyword retrieval and disclose reduced coverage.

Track response quality, latency and embedding usage by route. Compare both paths with identical constraints and response formats. The optional embedding service adds cost and a failure mode, so exact requests and the SQL fallback must remain operable independently.

## Genie search input verification · 27 December 2026

Direct production MCP with one isolated Bengaluru test profile returned nine dishes at or below ₹299 for `preference: "filling dinner"`, with `route: semantic` and `source: hybrid`. Sending the same text as `query` returned zero because the mixed route treated “dinner” as a required keyword. Another preference, “smoky and tangy,” returned eight dishes with `source: hybrid`. The test removed the temporary account and used no Groq calls. The original chat tool input is unverified.

Genie’s decision prompt and schema descriptions separate literal food requirements, open-ended descriptions and structured filters. This lets different descriptions use the semantic route while preserving explicit dish requirements and price filters. A live Genie replay is still needed to confirm the model emits the intended fields.
