# Evaluation Results

Timestamped JSON/JSONL outputs from `evals/runner.py` are written here and ignored by Git.
Summarize baseline and rerun metrics (all 5 required M6 metrics plus one explained failure and fix) in the root `README.md`.

## SQL search baseline

Run `npm run baseline:search` from the repo root with the seeded Twiggy Supabase catalogue and port 3101 free. It builds and starts Twiggy in explicit SQL mode, creates fresh eval users for two replays, then records all search attempts without retries. See the [pinned cases and expected IDs](../../tests/fixtures/search-sql-baseline.json).

The report records the catalogue hashes, Git HEAD and source fingerprint, ranking weights, discovered tool schema hash, returned IDs, latency and JSON-RPC body sizes. The local server's fetch guard permits only the configured Supabase Auth endpoints. The run requires evidence that the guard observed auth traffic and rejects unexpected HTTP requests. The SQL implementation has no embedding client. PostgreSQL uses its separate database connection.

The elapsed time includes local HTTP, remote authentication and remote database access. The baseline covers direct search calls and uses nearest-rank p50 and p95. Genie and hybrid comparisons have their own later gate checks.

The [reference capture](../baselines/search-sql-v1.json) passed 10 of 10 calls with zero embedding calls. The first run exposed a fixture omission in the exact dosa case. The source catalogue contains two eligible dishes at the same price and ETA, so the pinned fixture now expects both IDs in order.

## Gate 2.10 paired retrieval comparison

Build once, then launch three loopback instances of the same build with independent query caches. The runner sends application operations through authenticated MCP and provisions a fresh equivalent eval account for every attempt. It cleans up the accounts through Supabase. The local comparison uses ports 3111–3113 and leaves other local servers alone.

```sh
make build
node --import tsx scripts/check-retrieval.ts evals/results
```

The launcher verifies the configured Supabase target and blocks outbound HTTP except Supabase Auth and Gemini query embeddings where enabled. SQL runs without an embedding key. The third process forces the first embedding request to time out and compares its degraded response with the nonempty SQL result. This probe stays outside the paired accuracy and latency totals. No Genie, Groq or Mem0 calls are made.

See the [pinned cases](../datasets/gate-2.10.json). Status, call counts, response bytes and nearest-rank p50/p95 are recorded per mode and per route. Task time starts after account creation and MCP initialization and includes the scripted commerce sequence. The semantic repeat uses a different user with the same profile against the same warm process. The top-three check uses independently selected catalogue dish IDs in flattened result order and covers only the labeled cases. Empty availability cases for supplied intents 5 and 6 do not prove safety. The refusal uses a real excluded dish from a full menu.

Three timestamped reports record SQL results, hybrid results with the separate timeout probe, and the differences. LLM cost is zero. Query embedding cost is a paid-rate estimate from UTF-8 input length and [Google's published pricing](https://aistudio.google.com/docs/pricing#gemini-embedding). It excludes the prebuilt index and does not represent an invoice. Conversation latency, clarification and natural-language approval or refusal still require a live Genie run.

The captured 27 December 2026 IST run is preserved under [Gate 2.10 baselines](../baselines/gate-2.10/20261226T220508Z_retrieval-comparison.json), with its individual [SQL](../baselines/gate-2.10/20261226T220508Z_retrieval-sql.json) and [hybrid](../baselines/gate-2.10/20261226T220508Z_retrieval-hybrid.json) reports. Both modes passed all nine direct attempts with zero safety violations and tied on the five labeled top-three checks. The sample is too small to establish a latency or general retrieval-quality improvement.
