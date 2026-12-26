# Evaluation Results

Timestamped JSON/JSONL outputs from `evals/runner.py` are written here and ignored by Git.
Summarize baseline and rerun metrics (all 5 required M6 metrics plus one explained failure and fix) in the root `README.md`.

## SQL search baseline

Run `npm run baseline:search` from the repo root with the seeded Twiggy Supabase catalogue and port 3101 free. It builds and starts Twiggy in explicit SQL mode, creates fresh eval users for two replays, then records all search attempts without retries. See the [pinned cases and expected IDs](../../tests/fixtures/search-sql-baseline.json).

The report records the catalogue hashes, Git HEAD and source fingerprint, ranking weights, discovered tool schema hash, returned IDs, latency and JSON-RPC body sizes. The local server's fetch guard permits only the configured Supabase Auth endpoints. The run requires evidence that the guard observed auth traffic and rejects unexpected HTTP requests. The SQL implementation has no embedding client. PostgreSQL uses its separate database connection.

The elapsed time includes local HTTP, remote authentication and remote database access. The baseline covers direct search calls and uses nearest-rank p50 and p95. Genie and hybrid comparisons have their own later gate checks.

The [reference capture](../baselines/search-sql-v1.json) passed 10 of 10 calls with zero embedding calls. The first run exposed a fixture omission in the exact dosa case. The source catalogue contains two eligible dishes at the same price and ETA, so the pinned fixture now expects both IDs in order.
