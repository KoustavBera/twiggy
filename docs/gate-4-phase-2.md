# Gate 4 Phase 2 verification

Implementation handoff, 27 December 2026. The user reported 34/34 focused tests passing and completed the offline simulation. The user reran CI and the production build successfully after the reference-dish type fix. Continue with step 2. Keep [the checklist](checklist.md#gate-4--retrieval-and-genie-in-three-phases) open until results arrive. The [previous baseline](../evals/baselines/gate-2.10/) is historical. Its nine attempts per mode and five labeled searches are a different workload.

## 1. Offline first

Run from the repository root. Stop on the first failure and share the command and first error, without credentials. Finish any running local evaluation before reinstalling packages. The direct development dependency on js-tiktoken uses the version already in the lockfile.

```sh
make doctor && make install
node --import tsx --test tests/phase2.test.ts tests/hybrid-search.test.ts tests/search-routing.test.ts tests/menu.test.ts tests/genie-ordering.test.ts tests/genie.test.ts
node --import tsx scripts/phase2-benchmark.ts
make ci && make build
```

Expect passing tests, a cache simulation table, a timestamped JSON file in `evals/results/`, successful type checking and a production build. No model, auth or database calls in the component benchmark.

## 2. Direct MCP

Check that root .env points to the intended seeded Supabase test project with the current Gemini index. Never paste the file. Free local port 3101. Run sequentially immediately after the successful build above. Omit TWIGGY_REUSE_BUILD if code changed. The existing smoke launcher provisions and cleans up temporary eval users. The fallback test seeds a temporary user's cart and selects a missing index version in its own process. Neither command reindexes the catalogue. Each uses a real Gemini query embedding in addition to the forced timeout in the fallback run. No Groq or Mem0.

```sh
TWIGGY_REUSE_BUILD=1 npm run check:menu
TWIGGY_REUSE_BUILD=1 npm run check:search-fallback
```

Share the comparison table, JSON path, forced fallback statistics and final pass lines. On failure share the last check name. The paired report can exist before the remainder of the menu smoke finishes. Require the final pass too.

- **4.2** Two equivalent Bengaluru veg profiles exclude peanut. Reverse order on the second user. Compare the same R001 compact results with and without a redundant full menu read. Require identical selected IDs and independent catalogue checks. Compare per-attempt calls, menu reads, elapsed HTTP time, wire bytes and structured JSON tokens measured with o200k_base. This is payload size. Actual model token usage is unavailable in a model-free replay.
- **4.2a, c** No embedding fetch before the hybrid menu probe. Reuse the same query vector for a Jain profile excluding gluten. The R001 dosa results must disappear on the warm hit. Only vectors are shared.
- **4.2e** Confirm three forced degradations match SQL, including timeout and missing index. Report fallback share and nearest-rank p95 for this fault workload separately from normal traffic.
- **4.2f** Compare the full-menu eligible milder set against up to three substitutes for D0001. Require stored-vector metadata, zero query calls and unchanged cart. The missing-index run must use attributes and preserve the seeded cart. Compare token counts even if both approaches make one menu call.
- **4.3–4.4** The offline graph fixture returns one option. Check each displayed fact and the absence of fabricated choices. Direct cases include incompatible D0002, replacement of ₹343 D0001 under a ₹342 cap, an unavailable name and a ₹1 / 1-minute request. Require no over-limit recommendation and both hypothetical limits to be feasible together. A missing dish proves no safety assertion. See [ADR 002](adr/002-adaptive-menu.md) and [ADR 007](adr/007-recommendation-filters.md).

## 3. Opt-in Gemini sample

```sh
node --import tsx scripts/phase2-benchmark.ts --gemini
```

The same component benchmark adds two batches using the existing Gemini embedding client. Inputs are 25 trusted document strings, 25 name-only strings and nine synthetic queries. It sends no profiles or descriptions. No index writes. The client can retry rate limits. Share the table and report path. Stop on quota errors.

| Experiment | Control | Candidate and evidence |
| --- | --- | --- |
| 4.2a routing | Current descriptors | Add crisp and smoky in the harness only. Record changed routes and protect all exact dish names and negation. |
| 4.2b fields and depth | Trusted v1 fields, top 30 | Name only, top 3 or top 10, one change per row. Record local cosine and fusion timings, top-three hits, sample and projected catalogue costs. R001 has only 25 dishes before filtering. |
| 4.2c cache | 300 s | 60 and 900 s. Seven fixed times, alternating profiles, cold and warm delays, hits, calls and estimated query spend. |
| 4.2d fusion | Equal reciprocal rank weights | Vector multiplier 0.5 or 2. Three development and six separate held-out probes. Inspect per-query IDs, regressions, delta hits and deterministic repeats. |
| 4.2e timeout | 10 s | 1 and 2.5 s. Synthetic provider delays, fallback rate, nonempty keyword results and simulated p50/p95. |

The cache uses the real cache implementation with a controlled clock and fake encoder. Local lookup times include 20 CPU repetitions per case and exclude network and pgvector. Cost follows the dated estimate in evals/retrieval_eval.py, USD 0.15 per million estimated input tokens on 27 December 2026, rounded up per four UTF-8 bytes per input. Actual billing and retries are unknown.

## Decision after results

Record commit, configuration, report paths, deltas and any failed checks in the checklist. Retain current production fields, routing, depth, cache, fusion and timeout until measurements support a change. Reject safety regressions or lower success. The small sample cannot establish the roadmap's 30-request semantic release target. Defer full reindexing, changing operational defaults and claims of production speedups until justified. Phase 3 owns the larger final comparison and live Genie checks. Previous Genie evaluations predate the new decision schema and prompt.
