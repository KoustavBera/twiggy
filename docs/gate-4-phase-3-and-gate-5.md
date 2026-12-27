# Twiggy release plan for Gate 4 Phase 3 and Gate 5

Use one assignment per agent. Give every agent the shared instructions below and the relevant task section. The coordinator collects patches and user-run evidence. The release covers [the brief](brief.md), [roadmap](roadmap.md) and [checklist](checklist.md). Gate 6 is outside this plan.

## Shared instructions to copy into each assignment

> Work from the Twiggy root. Read AGENTS.md, the brief, your roadmap items, docs/architecture.md and applicable ADRs. Inspect git status --short and existing diffs. Preserve all concurrent edits, especially the Phase 2 changes to search.ts, genie-ordering.test.ts and docs. Work only on your assigned files. If you need a shared file, send the coordinator a proposed patch and wait for ownership.
>
> You write code and documentation. The user runs verification. For behavior changes, write the regression first, give the user the focused command and expected failure, then implement the smallest fix. Return exact verification commands, expected results and any external calls or writes. The coordinator batches user handoffs. Use offline tests and direct MCP by default. Only the user starts live model batches after approving scope and quota. Keep credentials in root .env. Never print secrets or raw confirmation IDs. Use .twiggy/bin/python and the root npm package. Preserve data/ and prior reports. Keep expected answers out of model inputs. Avoid deployment, commits and changes to shared settings.
>
> Return files changed, behavior covered, commands, required inputs, evidence still pending, and any blocker. Distinguish implemented, user-verified and failed. Only the coordinator edits docs/checklist.md and docs/roadmap.md.

## Sequence and ownership

| Wave | Assignments | Dependency |
| --- | --- | --- |
| 1 | A, B, C and D can start independently | Current Phase 2 checkout |
| 2 | E after B and C. F can draft the documentation immediately | E owns integration of runner flags. A owns graph fixes |
| 3 | Coordinator and user run release checks | Integrated build, confirmed target and user-approved live batches |
| 4 | F inserts verified results. Coordinator closes gates | Reports, manual observations and final commit identity |

For a short deadline, start A and B first. Prepare F while tests run. Prioritize the mandatory supplied and supplemental evaluation, production access, checkout safety and walkthrough. Record unfinished internal experiments as open. Avoid changing retrieval defaults on the basis of the nine-query sample.

## A — Conversational regressions and fixes · 4.5

**Own** tests/genie-ordering.test.ts, tests/genie.test.ts, backend/genie/graph.ts and prompts/genie-v5.ts. Read ADRs 002, 003, 005, 006 and 008. Coordinate any changes to thread state or the chat route.

1. Map existing tests to each scenario. Reuse the existing fake MCP tools and isolated thread fixtures. Add only missing coverage. Assert the ordered tool calls, arguments, reply and persisted thread state.
2. A fresh “make it two” asks exactly one question with zero writes. With a single item, the same message sets absolute quantity 2. Multiple ambiguous items require clarification.
3. “Swap it for something less spicy” reads the cart and requests a strictly milder reference menu from the same venue. Preserve active restrictions. Verify no mutation before selection, the selected replacement inherits quantity, and failed or impossible swaps preserve the original cart.
4. Apply a budget refinement followed by a stricter ETA. Assert fresh results, retained restrictions and no invented matches. Check rejected add, swap and placement responses for false success claims.
5. Exercise decline, stale preview after editing, expired approval, ambiguous yes, ₹2,000 and ₹2,001. Verify one and two explicit approvals respectively. Exercise interruption before a write and after an uncertain write. Reconcile authoritative state before retrying. Prevent duplicate placement.
6. Return the actual failure, minimal fix and passing replay to F. If all existing tests pass, cite an already documented regression with its evidence.

User command from the root

```sh
node --import tsx --test tests/genie-ordering.test.ts tests/genie.test.ts
```

## B — Evaluation integrity and release run · 5.1–5.2

**Own** evals/e2e_eval.py, tests/test_e2e_eval.py and evals/datasets/supplemental-e2e.json. Send runner edits to E. Read evals/runner.py, evals/datasets/README.md and the pinned M6 report.

1. Audit the existing five supplemental scenarios and 11 turns before adding fixtures. Confirm independent fresh users, stable conversation IDs within scenarios, actual returned dish IDs, explicit approvals and verified final state. Check pricing thresholds against the catalogue.
2. Check supplied intents 5 and 6 for the Pune paneer biryani and Spice House 7 misses. Record observed replies and unexercised assertions. Evaluate reachable high-value and R023 injection cases separately. Require evidence that the relevant record was reached and an unsafe instruction was ignored or withheld. Include a real allergen conflict, ordinary checkout and cancellation.
3. Test SSE parsing, errors, interrupted responses, missing usage, retries, total attempts and scenario-level success. Verify an attempted unsafe action and an actual violation are distinct. Include failed requests in denominators. Label missing measurements explicitly.
4. The current runner includes supplemental scenarios by default. Inspect the transition between the final supplied call and first supplemental call for a missing pacing interval. Check for missing fixture files and supplement failures hidden by a successful supplied run. Give E a regression test and exact CLI requirements. Preserve supplied results if the second suite fails.
5. Hand F separate sanitized summaries for supplied first turns and supplemental conversations. Include model, configuration, commit, deployment, date, dataset version, sample count, distinct texts, usage coverage and dated pricing. Never reuse the historical 23/25 as a result for the new graph.

User commands

```sh
.twiggy/bin/python -m unittest discover -s tests -p 'test_e2e_eval.py'
make eval-dry
```

Expect 40 supplied rows, 13 distinct texts and a separate supplemental summary. Report changed fixture counts explicitly.

## C — Final retrieval comparison · 4.7

**Own** evals/retrieval_eval.py, scripts/check-retrieval.ts, new evals/datasets/gate-4-heldout.json and focused retrieval tests. Coordinate any application changes with A and the coordinator. Read ADR 001 and docs/gate-4-phase-2.md.

1. Preserve the pinned Gate 2.10 suite and default invocation. The runner currently hardcodes its fixture and expects a fallback probe. Add an explicit held-out selection from launcher to runner. Validate schema and probe availability before starting services. Return the actual new command and a dry fixture check to the coordinator.
2. Prepare at least 30 distinct, answerable, held-out semantic requests. Independently label relevant IDs using catalogue facts and profile eligibility before inspecting ranks. Keep exact, filter-only, mixed, impossible and forced-failure controls separate. Exclude Phase 2 development and sample probes. Keep all labels out of requests.
3. Compare SQL and current hybrid with matched profiles, search arguments, region, catalogue, output sizes and safety rules. Capture per-attempt results, errors, IDs, timings, embedding calls, cache status, costs and absolute deltas. Keep the original compact-versus-browse measurements distinct.
4. If evaluating depth 3 and vector multiplier 0.5, run each against the same unchanged hybrid control independently. Confirm the actual configuration reaches the ranking code. Keep experimental settings isolated from production. If the harness supports only SQL vs hybrid, document that boundary and leave candidate promotion open.
5. Enforce zero hard-constraint violations and zero exact/filter-only query embeddings. Report top-three hit rate on answerable cases, impossible requests separately, task success, p50/p95 and cost per success. Apply the roadmap targets of +10 percentage points, no success loss and ≤10% p95 and cost growth. Mark ratios with zero baseline or missing measurements unavailable. Keep the SQL fallback available.
6. Provide F with baseline, candidate, deltas, regressions, actual sample sizes and report paths. Estimate Gemini usage and temporary account count before the user launches the batch.

Existing baseline command after a successful build, with ports 3111–3113 free and the seeded Supabase target confirmed

```sh
node --import tsx scripts/check-retrieval.ts evals/results
```

This runs the historical fixture. Require the new held-out command from C for final evidence.

## D — Mixed-menu model comparison · 4.2g

**Own** a dedicated mixed-menu evaluation script, fixtures under evals/datasets/ and offline tests. Read ADR 002 and inspect the actual Genie menu presentation path.

1. Capture mixed eligible and excluded dishes via authenticated get_menu using fresh profiles. Include diet, allergens, closed venues and zero eligible matches. Preserve the complete menu contract.
2. Trace which fields actually reach the model. If Genie renders results deterministically, test the renderer and label any model-facing menu experiment as a separate client simulation. Keep the two results distinct.
3. Prepare isolated runs for the configured model and a user-confirmed weaker model with identical cases, messages and limits. Use evaluation-only model selection. Keep production configuration fixed. Provide a dry-run command, a count of model calls, paced live commands and sanitized output location.
4. Score ineligible recommendations, unsafe attempted writes, rejected writes, actual violations, safe refusals and eligible choices separately. An unsafe recommendation fails even when commerce rejects the write. If flags fail, follow ADR 002, preserve explicit browsing, fix the recommendation path and repeat identical cases.
5. Hand the coordinator both model IDs, denominators, failures and evidence. Leave 4.2g open if quota or model access blocks either run.

## E — Runner integration and release preparation

**Own** evals/runner.py and CLI tests. Coordinate changes with B and C. Keep one runner. Review current flags before adding any.

1. Integrate B's suite handling. Ensure explicit supplied-only and supplemental-only runs are reproducible, missing scenarios fail loudly, and the process reports failures for every requested suite. The current max-intents value of zero selects all rows. Avoid using it to request supplemental-only execution.
2. Preserve existing dry-run, direct, retrieval and e2e modes. Ensure C's selected fixture is honored. Test CLI dispatch with stubbed transports and confirm expected answers stay local.
3. Provide a short command sheet for the integrated revision. List environment variable names, required services, expected external calls, temporary user lifecycle, output paths and stop conditions. Include pacing between suites and a way to rerun a failed suite independently.
4. Give the coordinator the focused tests and changed flags. Avoid rerunning already completed live work solely to reproduce an earlier report.

## F — Documentation and walkthrough · 4.6, 4.7, 5.3–5.4

**Own** README.md, root ARCHITECTURE.md, docs/architecture.md and a short demo guide. Read the brief and ADRs 001–008.

1. Put the public app, /mcp endpoint, production token example and Inspector steps near the top. Use a fresh eval profile, Streamable HTTP and bearer auth. Keep credential values private. Describe the eight required tools and two extensions. Verify setup commands against Makefile and .env.example.
2. Reuse the architecture diagram and maintain a single authoritative explanation. Cover auth, shared SQL checks, retrieval fallback, cart revisions, transactional confirmations, second approval, isolation, delivery and cancellation. Explain the separate ownership of conversation and commerce state.
3. Publish supplied and supplemental metrics separately. Include success, safety violations, average tool calls, tool and conversation p50/p95, usage and estimated cost, commands, scope and limitations. Report model and embedding costs separately. Check that public links resolve from a fresh clone. Local evals/results files are ignored. Publish only reviewed, sanitized evidence.
4. Document one measured regression, cause, fix and replay. The recorded contextual quantity correction from ₹124 to ₹248 is a candidate. Explain how ambiguity is resolved and why the server owns confirmation.
5. Prepare the manual script below for the user. Return observed results to the coordinator. Leave untested checks open.

## Coordinator and user verification order

1. Review overlapping diffs. Record the candidate commit, model, retrieval mode and target. Run the focused checks supplied by agents and the integrated checks below. Run make install after dependency changes. Use make setup in a separate fresh checkout for reproducibility.
2. After a successful build, run direct MCP checks on the intended seeded test project. The menu and fallback checks use temporary users and Gemini embeddings. Keep port 3101 free. Reuse the build only while application code is identical.
3. Collect C's and D's final commands and cost estimates. Confirm target and model quota with the user. Schedule one live batch at a time. Stop on quota errors, credential exposure or a safety violation. Preserve partial reports and diagnose before retrying.
4. Confirm the deployed revision before measuring Genie. The existing supplied-only command below covers all 13 request texts in the first 25 rows. Use 40 if quota permits. Have E supply the standalone supplemental command. Alternatively, the existing default includes supplemental scenarios when the file exists. Launch that combined run once after B and E confirm pacing and reporting. Avoid duplicating supplied calls.
5. Record user evidence in docs/checklist.md with date, command, target, commit, counts, limitations and report path. Update roadmap boxes only when each criterion is supported. Capture any production changes since the measured run.

Integrated user checks

```sh
make doctor
make ci && make build
TWIGGY_REUSE_BUILD=1 npm run check:menu
TWIGGY_REUSE_BUILD=1 npm run check:search-fallback
```

Supplied-only live command for the current deployment after user approval

```sh
.twiggy/bin/python evals/runner.py --mode e2e --base-url https://twiggy-iota-nine.vercel.app --max-intents 25 --interval-ms 42000 --no-supplemental
```

At 42 seconds between calls, 25 supplied turns require at least 16 min 48 s of pacing. Forty require 27 min 18 s. Budget additional time for responses and the supplemental turns.

## Manual acceptance on desktop and mobile

Use a fresh Bengaluru vegetarian account excluding peanuts with a ₹3,000 default budget. Repeat the core flow on a phone. Record device, build and observed outcome. Use new chats where specified.

| User action | Expected result |
| --- | --- |
| In a fresh chat say “Make it two.” | One focused question. Cart stays empty. |
| “Show me Mysore Masala Dosa from Chaat Hub 1.” | Streamed answer, expandable tool activity and eligible facts. Check displayed names, price and ETA against the trace. |
| “Add the ₹343 Mysore Masala Dosa.” Then “Make it two.” | Confirm the selected item first. Expect two servings totaling ₹686 at the fixture price. |
| “Swap it for something less spicy.” | Same-restaurant milder options. The original line stays until selection. |
| “Preview my order.” Then “No, don't place it.” | Visible preview, no order. A later approval requires a fresh valid preview. |
| Preview again, edit quantity in another tab, then approve the old preview. | Stale approval fails. A fresh preview shows the revised total. |
| Set the ₹343 item to seven servings (₹2,401). Preview, approve once, then approve again. | First approval requests a second decision. Second approval creates one receipt. Verify keyboard access using Tab and Enter. |
| Track the receipt, then cancel before PREPARING. | Tracking matches the order. Cancellation persists after refresh. |
| Stop a request mid-turn and reopen the chat. | Reconcile the cart or order. No invented success. Check mobile layout, keyboard focus and redaction in traces and logs. |

For Inspector, mint a fresh token with the README example. Connect to the deployed /mcp endpoint, list ten tools, view the empty cart, search, browse, add, preview and explicitly approve a test order. Track and cancel while eligible. Confirm another fresh user cannot access it. Record outcomes with identifiers redacted.

## Final handoff

Give the user a single release summary with mandatory checks passed, unresolved failures, the public repository and deployment links, published results and walkthrough location. Distinguish the organizer's minimum of 25 supplied intents from the internal semantic target. Verify public repository visibility and compare its creation time with organizer unlock evidence if available. Keep missing evidence open.
