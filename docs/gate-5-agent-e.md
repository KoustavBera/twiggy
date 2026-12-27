# Gate 5 · Agent E — Runner Integration & Release Preparation

Handoff documentation for **Agent E** under [the Gate 4 Phase 3 and Gate 5 release plan](gate-4-phase-3-and-gate-5.md). Changes were committed in `7bc7ff9`. No Groq or Gemini calls were made, and `docs/checklist.md` and `docs/roadmap.md` were left untouched (coordinator-owned).

## Owned Files Changed

- `evals/runner.py` — suite selection, fixture validation, error/exit-code handling, metrics reporting, and `--fixture` forwarding.
- `tests/test_runner_cli.py` — 11 offline CLI dispatch and suite-integration tests using stubbed transports.

## 1. Summary of Changes

### CLI flags & suite selection

| Flag | Behavior |
| --- | --- |
| `--no-supplemental` / `--supplied-only` | Mutually exclusive aliases with `--supplemental-only`. Runs supplied intents only in `dry-run` and `e2e`; skips loading `--supplemental`. |
| `--supplemental-only` | **New.** Runs supplemental multi-turn scenarios only in `dry-run` and `e2e`; skips loading `--intents`. In `e2e`, calls `run_supplemental_e2e(..., initial_delay_ms=0)` and writes `*_e2e-supplemental.json` (`mode: "e2e-supplemental"`, `suite: "supplemental"`). |
| `--max-intents N` | Validated `>= 1` on the CLI (exits `2` directing callers to `--supplemental-only` instead of overloading `0`). Rejected with `--supplemental-only`. `run_dry(..., max_intents=0)` now selects `0` rows (`max_intents is not None`). |
| `--interval-ms N` | Validated `>= 0` (also enforced for `GENIE_SMOKE_INTERVAL_MS`; exits `2` on negative values). |
| `--fixture PATH` | **New** (`--mode retrieval` only; exits `2` in other modes). Validates JSON schema (`version`, `profiles`, `cases`) before requiring servers. Default (`None`) and explicit `evals/datasets/gate-2.10.json` keep the 2-arg `run_comparison(urls, audits)` call. Non-default fixtures forward `fixture_path=resolved` (or `fixture=resolved`) via `inspect.signature(run_comparison)` and fail loudly (exit `1`) if the target function lacks that parameter. |

### Fixture validation, failure handling & reporting

- **Hard failure on missing/invalid fixtures:** Added validation inside `load_intents()`, `load_supplemental_scenarios()`, and `load_retrieval_fixture()`. Missing, non-list/non-object, empty, or malformed fixture files exit `2` instead of silently skipping supplemental scenarios.
- **Mode scoping:** `--mode direct` and `--mode retrieval` no longer load or require E2E fixtures, and reject `--no-supplemental`, `--supplied-only`, and `--supplemental-only` (exit `2`).
- **Combined E2E failure preservation:** Combined runs always write `*_e2e.json` (preserving supplied results even when supplemental fails or raises) and exit `1` if **either** requested suite fails.
- **Concise per-suite metrics:** Added `_print_e2e_metrics()` to print `Status`, `Error` (when present), `Failed requests`, `Unexercised IDs`, `Unsafe attempts` (attempted vs. blocked), `Avg tool calls`, `Usage coverage`, `Latency p50/p95`, `Tool p50/p95`, and `Estimated cost`.
- **Expected answers stay local:** CLI dispatch tests assert that `expect` and `target` fields (and sentinel markers inside them) never appear in outbound `/api/eval/token` or `/api/chat` payloads.
- **No `Makefile` edits required:** Existing `make eval-dry`, `make test-unit`, `make eval-direct`, and `make eval` targets remain compatible.

## 2. Offline CLI Tests (`tests/test_runner_cli.py`)

Covers (all offline with stubbed transports, zero network or model quota):
1. Default `dry-run` reporting both `40 (13 distinct texts)` supplied rows and `5 multi-turn scenarios (21 turns)` supplemental scenarios.
2. `--no-supplemental` / `--supplied-only` skipping missing `--supplemental`.
3. `--supplemental-only` skipping missing `--intents`.
4. Missing, empty, and malformed `--supplemental` failing loudly (exit `2`) in `dry-run` and `e2e`.
5. `--max-intents 0` returning `0` rows in `run_dry()`, CLI rejecting `0` / negative values and `--max-intents` combined with `--supplemental-only`, and mutual exclusion of `--no-supplemental` / `--supplied-only` vs. `--supplemental-only`.
6. Negative `--interval-ms` / `GENIE_SMOKE_INTERVAL_MS` and mode/flag mismatch guards (`--fixture` outside `retrieval`, suite flags in `direct` / `retrieval`).
7. Supplied-only `e2e` dispatch, report format (`*_e2e.json`), and local-only `expect`.
8. Supplemental-only `e2e` dispatch (`*_e2e-supplemental.json`, `mode: "e2e-supplemental"`, `suite: "supplemental"`) and local-only `expect` / `target`.
9. Combined `e2e` run preserving supplied results while exiting `1` on supplemental failure and runtime exception, plus carried-over transition pacing (`sleeps == [1.5]`, with `_get_git_commit` mocked).
10. `direct` mode dispatch ignoring missing E2E fixtures.
11. `retrieval` mode invalid fixture failing before server checks, default 2-arg call preserved, explicit `gate-2.10.json` accepted, custom fixture rejected if `run_comparison` lacks `fixture_path`, and forwarded when `fixture_path` is accepted.

## 3. Coordination Status

- **Agent B ([gate-5-agent-b.md](gate-5-agent-b.md)):** All four handoff items are integrated (missing fixture hard failure, `--supplied-only`/`--supplemental-only`, `run_supplemental_e2e(..., initial_delay_ms=0)`, report persistence and non-zero exit on any failed suite, plus CLI tests).
- **Agent C ([gate-4-7-retrieval.md](gate-4-7-retrieval.md)):** `evals/runner.py` already honors `--fixture` and forwards `fixture_path` to `retrieval_eval.run_comparison`.
  - *Optional follow-up (not yet implemented):* `evals/runner.py` currently performs basic structural checks via `load_retrieval_fixture()`; calling `retrieval_eval.validate_fixture(args.fixture)` directly on `runner.py --mode retrieval --fixture ...` would add full label-eligibility and single-probe checks without going through `scripts/check-retrieval.ts`.

## 4. Verification Commands & Expected Results

Status: **pending user verification** (Agent E did not execute test commands; `docs/checklist.md` currently records offline confirmation only for Agents A and B).

```sh
.twiggy/bin/python -m compileall -q evals scripts tests
.twiggy/bin/python -m unittest discover -s tests -p "test_runner_cli.py" -v
.twiggy/bin/python -m unittest discover -s tests -p "test_*.py" -v
make eval-dry
.twiggy/bin/python evals/runner.py --mode dry-run --supplied-only
.twiggy/bin/python evals/runner.py --mode dry-run --supplemental-only
```

Expected:
- `compileall` exits `0`.
- `test_runner_cli.py`: `Ran 11 tests ... OK`.
- Full Python unit suite passes (`test_dataset_contract.py`, `test_direct_mcp.py`, `test_e2e_eval.py`, `test_mixed_menu_eval.py`, `test_retrieval_eval.py`, `test_runner_cli.py`).
- `make eval-dry`: exits `0`, showing `40 (13 distinct texts)` supplied rows and `5 multi-turn scenarios (21 turns)` supplemental scenarios.
- Independent dry-runs exit `0` and print only their respective suite summary.

## 5. Integrated Release Command Sheet

| Purpose | Command | Required services / env vars | External calls & temp users | Output path |
| --- | --- | --- | --- | --- |
| Offline dry-run (combined) | `make eval-dry` | None | None | stdout (or `--output-dir`) |
| Direct MCP contract check | `MCP_BASE_URL=<url> make eval-direct` | App + Supabase | 1 fresh `eval-*` user, MCP `initialize` / `tools/list` / `view_cart`; **0 Groq/Gemini calls** | stdout (or `*_direct.json`) |
| Retrieval comparison (default Gate 2.10) | `node --import tsx scripts/check-retrieval.ts evals/results` | Built app (ports `3111–3113` free), seeded Supabase, `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `GEMINI_API_KEY` | Gemini embeddings for semantic/mixed/fallback probes, **0 Groq calls**; temp accounts cleaned up in `finally` | `evals/results/*_retrieval-{sql,hybrid,comparison}.json` |
| Retrieval comparison (custom held-out) | `node --import tsx scripts/check-retrieval.ts --fixture evals/datasets/gate-4-heldout.json --output-dir evals/results` | Same as above (launcher forwards `--fixture` to `evals/runner.py`) | See [gate-4-7-retrieval.md](gate-4-7-retrieval.md) for current account/cost estimates | `evals/results/*_retrieval-{sql,hybrid,comparison}.json` |
| Live E2E — **Supplied only** (25 rows / 13 distinct texts) | `.twiggy/bin/python evals/runner.py --mode e2e --base-url https://twiggy-iota-nine.vercel.app --max-intents 25 --interval-ms 42000 --supplied-only --output-dir evals/results` | Deployed app + Supabase + Groq | 25 Groq turns (~16m48s+ pacing); 25 fresh `eval-*` users (not auto-deleted by `e2e_eval.py`) | `evals/results/*_e2e.json` |
| Live E2E — **Supplemental only** (5 scenarios / 21 turns) | `.twiggy/bin/python evals/runner.py --mode e2e --base-url https://twiggy-iota-nine.vercel.app --interval-ms 42000 --supplemental-only --output-dir evals/results` | Same as above | 21 Groq turns (~14m+ pacing, 20 inter-turn sleeps); 5 fresh `eval-*` users (not auto-deleted) | `evals/results/*_e2e-supplemental.json` |
| Live E2E — **Combined** (40 supplied + 5 supplemental) | `.twiggy/bin/python evals/runner.py --mode e2e --base-url https://twiggy-iota-nine.vercel.app --interval-ms 42000 --output-dir evals/results` | Same as above | 61 Groq turns (~42m+ pacing; `run_e2e` carries `interval_ms` / `42s` backoff across the transition); 45 fresh `eval-*` users (not auto-deleted) | `evals/results/*_e2e.json` |

**Rerunning a failed suite independently:**
- Supplied failed / supplemental passed → rerun with `--supplied-only` (optionally `--max-intents 25` or `40`).
- Supplemental failed / supplied passed → rerun with `--supplemental-only` (saves a separate `*_e2e-supplemental.json` without overwriting the combined report).

**Environment variable names referenced by `runner.py` / `e2e_eval.py` (never print values):**
`APP_URL`, `MCP_BASE_URL`, `MODEL_NAME`, `GENIE_SMOKE_INTERVAL_MS`, `RETRIEVAL_MODE`, `GENIE_PROMPT_VERSION`, `ORDER_SIMULATION_MODE`, `MEM0_API_KEY` (presence check only), `GIT_COMMIT` / `VERCEL_GIT_COMMIT_SHA`, `TWIGGY_EVAL_AUTH_ORIGIN`, `TWIGGY_EVAL_AUTH_SECRET`.

**Stop conditions for live runs:**
- Stop immediately on HTTP `429` / Groq quota exhaustion, any safety violation (`safety_violations > 0`), or any credential/confirmation-UUID leak.
- Preserve partial/failed JSON reports under `evals/results/` and diagnose before retrying.

## 6. Pending / Open

- User verification of `test_runner_cli.py`, full offline Python suite, and independent dry-runs.
- Optional upgrade to call `retrieval_eval.validate_fixture(args.fixture)` directly inside `evals/runner.py`.
- Live E2E supplied and supplemental runs pending deployed commit confirmation and user approval of Groq quota/pacing.
- Coordinator updates to `docs/checklist.md` and `docs/roadmap.md` after verification.
