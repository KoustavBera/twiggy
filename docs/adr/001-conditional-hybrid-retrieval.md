# 001 · Conditional hybrid retrieval for search_restaurants

**Accepted design.** The [product brief](../idea.md) defines the client experience. [Gate 2](../roadmap.md#gate-2--first-conversational-order-m1m6) delivers working hybrid search and a reproducible SQL baseline. Gate 4 optimizes both retrieval quality and cost against the [benchmark protocol](../roadmap.md#benchmark-protocol).

Use server configuration to select `RETRIEVAL_MODE=sql` or `RETRIEVAL_MODE=hybrid` behind the same API and MCP contracts. SQL mode never requires embeddings. Hybrid mode must demonstrate a real eligible vector match through deployed MCP. Record fallback separately so a provider outage cannot pass that check. Use deterministic fixtures for offline tests.

Decide the embedding model, dimensions, storage and initial fusion weights during Gate 2. Evaluate pgvector in the existing Supabase database first. Record the choices and versions with the baseline before tuning.

Exact catalogue requests benefit from predictable keyword matches. Descriptive requests may express preferences that never appear in dish names. Use one MCP search tool with structured filters and optional query text. Route inside the shared search service so all clients benefit without an extra LLM decision.

1. Resolve profile and request constraints. Use SQL to establish eligibility for both retrieval paths. Classify normalized text with deterministic catalogue and descriptive-term rules. Exact and filter-only queries skip embeddings, including when the result is empty.
2. For descriptive or mixed requests, run keyword retrieval and query embedding lookup concurrently. Precompute dish embeddings from trusted fields and refresh changed records. Cache only query vectors by normalized text and embedding model version with bounded retention. Reapply each caller's constraints on every search.
3. Once the query vector and eligibility constraints are available, retrieve similar eligible dishes. Merge keyword and vector hits by original dish ID, apply weighted preferences and use stable tie-breaking. Keep explicit item requirements intact. Similarity cannot establish ingredients, nutritional values or allergen safety.
4. Return compact ranked restaurant groups with matching dish facts. Separate verified alternatives from eligible results. If semantic retrieval fails, fall back to keyword retrieval and disclose reduced coverage.

Track response quality, latency and embedding usage by route. Compare both paths with identical constraints and response formats. The optional embedding service adds cost and a failure mode, so exact requests and the SQL fallback must remain operable independently.
