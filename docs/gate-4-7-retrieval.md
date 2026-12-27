# Gate 4.7 Retrieval Comparison Handoff (Agent C)

Status as of 27 December 2026: **Full paired MCP run completed. Hybrid missed the latency target.**
Do not mark Gate 4.7 complete until a live comparison report is produced and reviewed.

## Files owned / added

- `evals/retrieval_eval.py` — adds `--validate`, `validate_fixture`, empty-semantic `source: "sql"` handling in hybrid mode, `by_control_group`, separate answerable-semantic vs. impossible metrics, `exact_filter_only_embedding_calls`, `"unavailable"` zero-baseline ratios, `release_targets`, and read-only MCP session reuse per `(mode, profile)`.
- `scripts/check-retrieval.ts` — preserves default Gate 2.10 invocation; adds `--fixture <path>`, `--output-dir <path>`, and `--dry-run`. Validates fixture schema, label eligibility, and single `fallback_probe` before reading `.env` or starting servers.
- `evals/datasets/gate-4-heldout.json` — full held-out suite (`gate-4-heldout-v1`, 49 cases, **34** distinct answerable semantic queries across 10 profiles, 6 cities, 4 diets, 7 allergens, and 8 cuisines; excludes Phase 2 dev/sample probes and Gate 2.10 probes).
- `evals/datasets/gate-4-heldout-lite.json` — fast low-quota subset (`gate-4-heldout-lite-v1`, 12 cases, 3 profiles, **6** distinct answerable semantic queries). Does **not** satisfy the 30-query internal Gate 4.7 target.
- `tests/test_retrieval_eval.py` — 12 offline unit tests.

## Verified offline (27 December 2026)

- `.twiggy/bin/python -m unittest discover -s tests -p 'test_retrieval_eval.py'` — 12/12 passed after session reuse.
- `node --import tsx scripts/check-retrieval.ts --fixture evals/datasets/gate-4-heldout.json --dry-run` — `"valid": true`, 34 distinct answerable semantic queries, 0 warnings.
- `node --import tsx scripts/check-retrieval.ts --dry-run` — `"valid": true`, pinned `gate-2.10-direct-v1`.
- `.twiggy/bin/python evals/retrieval_eval.py --validate evals/datasets/gate-4-heldout-lite.json` — `"valid": true`, 12 cases, 6 distinct answerable semantic queries (expected `< 30` warning).

## Failure diagnosed & fixed (Supabase Auth rate limit)

- First live attempt on `gate-4-heldout.json` created fresh accounts per case back-to-back.
- Cases 1–29 passed SQL baseline search checks (2/24 semantic hits by chance on SQL before the limit hit); case #30 (`sem-layered-goat-rice-pot`) failed `initialize` and cases #31–32 failed `POST /api/eval/token` due to Supabase Auth's 30-request rate limit.
- **Fix:** `evals/retrieval_eval.py` now reuses one fresh isolated MCP session per `(mode, profile)` for single-run read-only cases, while still minting a fresh account for every `checkout` case, every `repetitions > 1` case (preserving Gate 2.10's cache isolation test), and the `fallback` probe. `EvalUsers.provision` now also includes `(HTTP {status})` on failure.

## Fixture estimates (0 Groq / 0 Mem0 calls)

| Fixture | Cases / attempts per mode | Temp Supabase accounts (with reuse / without) | Est. Gemini calls (incl. 1 timeout probe) | Est. paid USD (`$0.15 / 1M`, 2026-12-27) | Satisfies 30-query target? |
| --- | ---: | ---: | ---: | ---: | --- |
| `gate-2.10.json` (default) | 8 / 9 | 19 / 19 *(checkouts + repeat stay fresh)* | 4 | `$0.0000024` | No (pinned baseline) |
| `gate-4-heldout-lite.json` | 12 / 12 | **7** / 25 | 9 (~113 tokens) | `$0.000017` | No (6 semantic queries) |
| `gate-4-heldout.json` | 49 / 49 | **21** / 99 | 40 (~512 tokens) | `$0.0000768` | Yes (34 semantic queries) |

*(Token/cost estimates assume zero query cache hits and no retries.)*

## Commands to run later

Prerequisites for live runs: latest `make build`, ports `3111–3113` free, root `.env` pointing to the seeded Supabase test project with the current Gemini index and valid `GEMINI_API_KEY`. Wait ~2–5 minutes after any prior Auth 429 before launching.

1. **Offline unit tests (includes the new session-reuse test):**
   ```sh
   .twiggy/bin/python -m unittest discover -s tests -p 'test_retrieval_eval.py'
   ```
   Expected: `Ran 12 tests ... OK`.

2. **Fast low-quota smoke comparison (7 accounts, 9 Gemini calls):**
   ```sh
   node --import tsx scripts/check-retrieval.ts --fixture evals/datasets/gate-4-heldout-lite.json --output-dir evals/results
   ```

3. **Full Gate 4.7 held-out comparison (21 accounts, 40 Gemini calls):**
   ```sh
   node --import tsx scripts/check-retrieval.ts --fixture evals/datasets/gate-4-heldout.json --output-dir evals/results
   ```

4. **Default pinned Gate 2.10 comparison (unchanged):**
   ```sh
   node --import tsx scripts/check-retrieval.ts evals/results
   ```

Each live run saves `*_retrieval-sql.json`, `*_retrieval-hybrid.json`, and `*_retrieval-comparison.json` in `evals/results/`.

## Open items & boundaries

- **Live Gate 4.7 held-out comparison** completed. See local reports under `evals/results/20261227T134903Z_retrieval-{sql,hybrid,comparison}.json`. Forced fallback matched SQL and cleanup removed all 21 accounts. Exact and filter-only requests used zero embeddings.
- **Accuracy** improved from 19/49 to 40/49 tasks. Semantic top-three hits rose from 4/34 to 25/34 (+61.76 percentage points). Both modes recorded zero safety violations. Hybrid lost one SQL hit on `sem-buttered-mash-with-buns`.
- **Latency** increased from 2,769 to 5,183 ms task p95 (+87.18%) and from 2,696 to 5,183 ms tool p95 (+92.25%). Both exceeded the 10% target. Relative cost per success is unavailable because SQL embedding spend was zero.
- **Experimental variants (`depth 3`, `vector multiplier 0.5`):** **open / not run** — `backend/commerce/search.ts` hardcodes candidate depth `30` and default RRF vector weight `1` without isolated runtime overrides. Every comparison report records `experimental_variants: "not_run_sql_vs_hybrid_only..."`.
- **Gate 4.2 compact-vs-browse (`npm run check:menu`):** reported separately from retrieval comparisons.
- **Runner integration (Agent E):** `evals/runner.py` already honors `--fixture` and forwards `fixture_path` to `run_comparison`. Direct `runner.py` invocations can optionally call `retrieval_eval.validate_fixture(args.fixture)` for full label-eligibility and single-probe checks.
