Completed work and planned checks. See the [roadmap](roadmap.md) for acceptance criteria.

## Gate 1 · Phases 1 and 2

### Phase 1 · Prerequisites and contracts

- [x] Ran `make doctor` and `make eval-dry`. Confirmed 120 restaurants, 3,000 dishes and 40 intents.
- [x] Confirmed the GitHub repository is public and was created on 25 December 2026 at 18:34:32 IST.
- [ ] Repository timing remains unverified. The supplied brief gives no unlock timestamp. Continue with database verification.
- [x] Recorded the eval-token and empty-cart examples as [compatibility fixtures](gate-1-contracts.md) with offline validation.
- [x] Compared the fixtures with the organizer's brief and recorded which fields are project choices.

### Phase 2 · Application foundation

- [x] Added one root Next.js App Router app, strict TypeScript, ESLint, Prettier and Node 22 CI configuration.
- [x] Reviewed the existing `.env.example` and added a backend configuration validator that reports field names only. Live clients will use it when wired in.
- [x] Added a process health route and deployment exclusions for local credentials and caches.
- [x] Generated the root npm lockfile and verified `make install`. The final npm audit reported zero findings.
- [x] Verified `make dev` over HTTP, `make ci` with six tests, and `make build`. ESLint reported four warnings in existing local agent tooling.
- [x] Deployed the foundation to Vercel and independently verified HTTP 200 and `{"status":"ok"}` from the [public HTTPS health endpoint](https://twiggy-iota-nine.vercel.app/api/health).
- [x] Applied the Drizzle persistence migration to the confirmed Twiggy Supabase project using a verified TLS connection.
- [x] Configured the linked Vercel Production database secret and redeployed. Verified the synthetic profile write and read across separate HTTPS requests and database connections, duplicate-write rejection, and probe cleanup.
- [x] Reran `make ci`, `make build`, and the production health check after the persistence change.

### Gate 1.4 · Supabase and MCP authentication

- [x] Added Supabase signup and password-login API routes.
- [x] Migrated private profiles with ownership enforced by a foreign key to Supabase Auth.
- [x] Added the eval-token endpoint and verified that two identical requests create distinct users and stored profiles against real Supabase.
- [x] Added bearer authentication at `/mcp` and verified the authenticated Streamable HTTP handshake and invalid credential handling.
- [x] Added README token instructions and an offline signup confirmation test.
- [x] User verified production signup HTTP 202 and password login HTTP 200.
- [x] User confirmed receipt of the signup email and completion of verification.
- [x] Configured Vercel Production Supabase Auth settings, deployed, and passed the auth smoke check over public HTTPS. The synthetic accounts were removed and the public health check passed.

### Gate 1.5 · Authenticated cart reads

- [x] Applied the private carts migration and made eval provisioning create an initial empty cart.
- [x] Deployed typed `view_cart` with owner-scoped reads based on verified Supabase credentials.
- [x] Ran CI and the production build.
- [x] Verified live MCP discovery, two-user isolation, rejected foreign user arguments, unchanged stored cart on repeat reads, and synthetic account cleanup.
- [x] Documented how to exercise signup and email confirmation. The user completed the real-inbox check under 1.4.

### Gate 1.6 · Direct MCP and Inspector

- [x] Implemented the model-free direct Python suite and verified it against production.
- [x] Used MCP Inspector 2.20.0 over public HTTPS to discover and call `view_cart`. It matched the Python result and rejected an invalid bearer.
- [x] Recorded the commands, timing and response size. `make ci` passed.
- [ ] Repository creation after unlock remains unverified under 1.1. The supplied organizer brief omitted the unlock time.

## Gate 2 · First conversational order and hybrid search

- [x] **2.1** Added Drizzle catalogue tables, a dish-to-restaurant foreign key and indexes for city and menu lookup. Applied migration `0003_catalogue` to the configured Twiggy Supabase project.
- [x] **2.1** Ran `make db-seed` twice. The first run inserted 120 restaurants and 3,000 dishes. The second inserted zero rows. Both verified every field, original ID, restaurant link and all 430 zero-spice dishes. The JSON fixtures were unchanged.
- [x] **2.2** Added bearer-authenticated profile reads and updates through the shared commerce service. Store delivery address and coordinates alongside city, diet, allergens and budget in the existing private profile row.
- [x] **2.2** Added regression coverage for city-only profiles, invalid coordinates and foreign owner fields. Preserved the eval token request and response contract.
- [x] **2.2** Verified persistence and owner isolation against Twiggy Supabase with `npm run auth:smoke -- http://127.0.0.1:3101 --profiles`. The smoke run removed its temporary accounts.
- [x] **2.3** Implemented shared SQL eligibility and ETA, plus quantity-based cart totals with inclusive limits. Documented the ETA assumptions and diet rules.
- [x] **2.3** Verified SQL filters and ETA against the seeded Supabase catalogue with `node --import tsx scripts/commerce-checks-smoke.ts` in a read-only transaction. `make ci` and `make build` passed.
- [x] **2.4** Implemented the shared SQL search, normalized keyword matching and weighted ranking. Added typed MCP discovery and an authenticated Commerce API route.
- [x] **2.4** Verified direct MCP discovery, valid and rejected searches, profile isolation, Commerce API parity and unchanged cart state with `node --import tsx scripts/search-mcp-smoke.ts` against the production build on localhost port 3101. Run `npm run check:search` to build and start the local server automatically. The script reports call times and response sizes and removes its temporary eval users.
- [x] **2.4a** Pinned the benchmark requests, profiles, ordered result IDs and ranking weights. Added `npm run baseline:search` with a fetch guard and machine-readable MCP measurements.
- [x] **2.4a** Saved the [verified SQL baseline](../evals/baselines/search-sql-v1.json). Both replays matched all five cases. The guard recorded 24 Supabase Auth fetches and zero other outbound fetch attempts.
- [x] **2.4b** Pinned MiniLM and verified normalized 384-dimensional output with a local CPU pilot. Applied private pgvector storage to Twiggy Supabase.
- [x] **2.4b** Verified pgvector cosine lookup with real pilot vectors and rollback of the temporary rows. All ten SQL baseline calls passed with an empty Hugging Face token and zero embedding calls. Hosted inference returned HTTP 402.
- [x] **2.4c** Locked optional CPU dependencies and tested trusted text generation, content hashes and version invalidation.
- [x] **2.4c** Switched hosted embedding provider to Gemini `gemini-embedding-001` (`outputDimensionality: 384`, L2-normalized, index version `gemini-embedding-001:v1beta:gemini-api-384:dish-v1`) after Hugging Face Inference Providers returned HTTP 402 (card verification required). Added `GEMINI_API_KEY` placeholder to `.env.example`, HTTPS batch retry/backoff for free-tier `429` pacing, and unit tests for normalization.
- [x] **2.4c** Re-indexed all 3,000 Supabase dish rows from 633 distinct texts with Gemini `gemini-embedding-001` (`outputDimensionality: 384`, index version `gemini-embedding-001:v1beta:gemini-api-384:dish-v1`) using resumable batch commits and 62s free-tier pacing. Verified 3,000 matching dish IDs and hashes.
- [x] **2.4d** Implemented deterministic routing and added regression tests for all four routes, retained keywords and negation. MCP reports the selected route and actual SQL source.
- [x] **2.4d** Verified five guarded calls over MCP with `npm run check:search-routing`. All four routes passed and the audit observed zero embedding or chat-model fetches. All ten SQL baseline calls matched the pinned result IDs and discovery schema.
- [x] **2.4e** Added local MiniLM query encoding, eligible pgvector lookup and stable fusion by dish ID. Added regression tests for required dish words and duplicate results.
- [x] **2.4e** Verified semantic retrieval beyond keyword overlap, mixed paneer, budget, ETA and allergen constraints, stable ordering and no duplicate dish IDs through local production MCP against Twiggy Supabase. The guard recorded zero outbound model fetches. All ten SQL baseline calls matched the pinned IDs and tool schema.
- [x] **2.4e** Smoke-tested hybrid search on the public deployment (`https://twiggy-iota-nine.vercel.app/mcp`). Confirmed all 3,000 Gemini `gemini-embedding-001:v1beta:gemini-api-384:dish-v1` dish vectors in Supabase, set `RETRIEVAL_MODE=hybrid` in Vercel Production, and redeployed. Live `/mcp` search for `preference: "dairy product"` returned `Rasmalai (Special)` (`R031`, ₹124) and `Rasmalai` (`R007`, ₹148) with `allergens: ["dairy", "tree_nut"]`.
- [x] **2.4f** Wired the bounded, versioned query vector cache into semantic and mixed searches. Added MCP cache metrics and regression tests for normalization, model version changes, expiry, eviction and failed calls.
- [x] **2.4f** Verified one cold Gemini request and zero warm requests through local production MCP. The second user shared the vector and received fresh dairy exclusions. All ten SQL baseline calls matched the pinned IDs and tool schema. The public endpoint returned no hybrid or cache metadata.
- [x] **2.4g** Ran `npm run check:search-fallback`. Gemini timeout and missing vectors returned three degraded SQL responses matching the eligible exact reference. The nonempty cart and its stored revision matched before and after, and the temporary user was removed.
- [x] **2.5–2.5a** Verified full and targeted menus, personalized flags for two profiles, closure, invalid and missing IDs, zero matches and the R023 injection case with `npm run check:menu`.
- [x] **2.5b** Verified scoped targeted menus return only eligible dishes in SQL and hybrid mode.
- [x] **2.5b** Submitted an excluded dish from the full R001 browse to `add_to_cart` and verified rejection with no change to the cart.
- [x] **2.6** Ran `npm run check:genie` against the local production build and deployed MCP. Verified authenticated discovery, a grounded Groq streaming turn and exactly one clarification with no tool calls. Checked mobile sign-in, profile setup, streamed text, tool trace and sign-out in Chrome with synthetic API responses.
- [x] **2.6a · Phase 1** Migrated Genie from the autonomous loop to a compiled LangGraph.js graph with structured Groq decisions, grounded reads (`search_restaurants`, `get_menu`, `view_cart`), and single-quote heat/preference validation. Passed 7/7 local live Phase 1 checks and Playwright browser trace check.
- [x] **2.6a · Phase 2** Added Supabase Postgres thread checkpoints (`twiggy_private` with RLS and transaction-scoped advisory locks), conversation UUID scoping, and `applySearchChange()` state merging. Passed 10/10 turns on the ten-turn recommendation replay with Mem0 disabled, plus fresh-thread and cross-user isolation probes.
- [x] **2.6a · Phase 3** Added optional hosted Mem0 personalization in `backend/genie/memory.ts` (`mem0ai` ^3.3.1, opaque `tgm_*` user key, `infer: false`, soft-only hints, 4 s timeout, non-checkpointed `data-memory` stream events) and `prompts/genie-v5.ts`. Fixed Mem0 v3 `add()` response parsing (`{ status: "SUCCEEDED", results: [{ id }] }`). Passed live two-user save, budget-rejection, new-thread recall, contrary override, User B isolation, and `MEM0_API_KEY=` fallback checks; verified `MEM0_API_KEY` is set in Vercel Production and deployed (`fd7ea63`).
- [x] **2.6a · Production MCP & hybrid check** Verified live `https://twiggy-iota-nine.vercel.app/mcp` directly after enabling `RETRIEVAL_MODE=hybrid`: discovered `view_cart`, `search_restaurants`, and `get_menu`, and verified spicy search (`min_spice: 4`), dairy semantic search (`preference: "dairy product"`), and targeted `R031` menu (`max_total: 150`). All temp eval accounts were cleaned up.
- [x] **2.6a · Option A presentation (deployed)** Separated `greet`, `acknowledge`, and `clarify(capability)` in `prompts/genie-v5.ts` and `backend/genie/graph.ts`, diversified displayed restaurants (1 dish per restaurant first), removed raw `(Rxxx)` IDs from user prose, improved the semantic-match caveat, and added a closing prompt. Committed in `b619eb1` (docs in `7964a07`) and confirmed live on Vercel Production (`twiggy-7q8ddutmi-koustavberas-projects.vercel.app`, `/api/health` HTTP 200, unauthenticated `/api/chat` HTTP 401).
- [x] **2.6a · Phase 4 (closed)** Added `evals/datasets/phase4-unfamiliar.json` and `--phase4` in `scripts/genie-smoke.ts`, updated `AGENTS.md` to default all testing to direct `/mcp` (no Groq calls), and passed **15/15 direct `/mcp` checks** on Vercel Production (`RETRIEVAL_MODE=hybrid`, 0 Groq/Mem0 calls, 0 safety violations, 2/2 temp eval accounts cleaned up). Earlier live Genie runs on Vercel Production passed 6/6 paced turns before stopping to conserve Groq free-tier quota (see [roadmap](roadmap.md) for the disclosed `"kuch halka aur sasta dikhao"` finding, 429 OTPM note, and `"under 300"` variance). Advancing to Gate 2.7.
- [x] **2.7** Verified the add contract, concurrent retries and isolation over local HTTP MCP and checked Commerce API parity. Wired the live Genie cart panel to direct MCP with no model call. Run `node --import tsx scripts/cart-mcp-smoke.ts http://127.0.0.1:3102` with a local server and the Gate 2.7 migration applied to its configured Twiggy database.
- [x] **2.7a** Direct MCP verified live warnings and blocked checkout for closure, unavailable dish, and changed diet or allergen restrictions. Stored items and revision were preserved.
- [x] **2.7b** Recorded add → displayed total → preview with zero intervening `view_cart` calls. Closing an isolated restaurant after an add blocked preview without changing the cart or issuing an ID.
- [x] **2.8** Direct MCP verified empty-cart rejection, a valid preview, and authoritative repricing at the ₹2,000/₹2,001 threshold. Run `node --import tsx scripts/preview-mcp-smoke.ts http://127.0.0.1:3102` with a local server, the Gate 2.8 migration applied, and the default 300-second TTL.
- [x] **2.8a** Verified the persisted owner, revision, total, stage, UUID and expiry. Used explicit clock values just before and at expiry. Verified an idempotent add replay leaves previews active and a committed add revokes them.
- [x] **2.8b** Rendered the panel's preview component from a direct MCP result and verified the required display fields and confirmation ID redaction. No browser replay or Groq calls. Cleaned up temporary users and catalogue fixtures.
- [x] **2.9** Direct MCP verified one stored order from an explicit ₹2,000 approval despite concurrent retries, and zero orders from preview alone or a ₹2,001 attempt. Verified confirmation rejection, live revalidation, cart clearing on success, and unchanged state on high-value rejection. The panel's Decline action sends no placement call. No browser replay or Groq calls.
  - Reproduce against the local server with the Gate 2.9 migration and the default preview TTL using `node --import tsx scripts/preview-mcp-smoke.ts http://127.0.0.1:3102 --place`. The suite uses and removes temporary users and isolated catalogue fixtures.
- [x] **2.10 · Direct MCP baseline** Saved [paired SQL and hybrid reports](../evals/baselines/gate-2.10/20261226T220508Z_retrieval-comparison.json). Both passed 9/9 attempts with zero safety violations. Verified live vectors, cache hits, exact/filter-only embedding bypass, and a separately forced SQL fallback. Verified scripted approval, declined preview with an unchanged cart, and a real diet refusal. Removed 19/19 temporary accounts. Zero Groq calls.
- [ ] **2.10 · Live Genie evidence** Still needed for clarification, natural-language refusal and approval, full conversation timing, and model usage/cost.
  - [x] Implemented `evals/e2e_eval.py` (`evals/runner.py --mode e2e`) with M6 metric reporting (`task_success`, `safety_violations`, `avg_tool_calls`, full/tool `p50`/`p95` latency, `estimated_cost_usd`) and `data-usage` streaming from `/api/chat`. Verified offline in `tests/test_e2e_eval.py`.
  - [ ] Run paced live `--mode e2e` (25–40 intents) after deploying the latest build.

## Gate 3 · Complete MCP and transaction safety

- [x] **3.1 · Local MCP** Verified all four `update_cart` actions, legacy add increments, action-specific input rejection, and owner isolation. Swaps preserve servings, merge duplicate lines, and leave the cart unchanged on rejection. Verified removal of unavailable items and clearing order restrictions when the cart empties.
- [x] **3.1a** Verified immediate cart snapshots, concurrent idempotent replay, and preview invalidation after a committed edit. Failed swaps preserved the preview.
- [x] **3.1b · Local MCP** Verified structured alternatives for a blocked swap, explicit restaurant-switch and budget approval, hard-cap rejection, and the preview flag at ₹2,000 and ₹2,001. The local cart suite uses `--update` and the local preview suite uses `--place`. Zero Groq calls.

Reproduce with `node --import tsx scripts/cart-mcp-smoke.ts http://127.0.0.1:3102 --update`. The run used local HTTP MCP, removed both temporary eval accounts, and made zero Groq calls.

- [x] **3.2** Local MCP verified that cart edits preserve request exclusions and hard caps. Rejected swaps preserved the cart.
- [x] **3.3–3.3a · Local MCP** At ₹2,000 one approval placed the order. At ₹2,001 a first-approval race issued one distinct second ID with the original deadline and created no order. Local tests rejected a foreign, stale or expired second ID. The final race placed one order. The focused final approval check used `preview-mcp-smoke.ts` with `--high-only` against the local production build.
- [x] **3.3b** Genie now wires all 10 MCP tools (`add_to_cart`, `update_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, `get_order_history`) with code-enforced two-stage approval above ₹2,000, restaurant-switch/budget-overrun confirmation, and confirmation-ID redaction (`tests/genie-ordering.test.ts`).
  - [x] 27 December 2026: Live Vercel Production browser run verified search → restaurant-switch approval (`₹272` cart → `₹124` `Peanut Chikki (Special)`) → update to `₹248` → preview (no UUID leaked) → `"yes"` place → track (`placed`, 0%) → cancel confirmation → `"Yes"` cancel (`cancelled`). Follow-up polish forwarded redacted MCP error text into tool pills, tightened `"make it two"` cart-context routing in `prompts/genie-v5.ts`, and added distinct order tool icons (`make ci` and `make build` passed).
  - [x] 27 December 2026 (post-polish live Vercel Production re-check): Confirmed `"Make it two"` right after `add_to_cart` resolved cleanly (`Viewed cart · ₹124` → `Updated cart · ₹248`), and verified the full **>₹2,000 double-approval** flow (`17 × Peanut Chikki (Special)`, `₹2,108`): `Previewed order · ₹2108` (no UUID, requested two approvals) → `"yes"` → `Second approval needed` (not placed yet) → `"yes"` → `Placed order · ₹2108` with topbar cart cleared.
  - [x] 27 December 2026 (MCP Inspector v2.20.0 CLI on `https://twiggy-iota-nine.vercel.app/mcp`, 0 Groq calls): Discovered all 10 tools → `add_to_cart` (`10 × D2107 Rava Upma`, ₹2,720) → `preview_order` (`double_confirmation_required: true`) → Stage 1 `place_order` returned `additional_confirmation_required` with a distinct second ID (`get_order_history` count = `0`) → Stage 2 `place_order` returned `PLACED` (₹2,720) → replaying the first ID returned `isError: true` (`rc=5`, `tool_is_error`). Temp config file removed; tokens and IDs redacted. *(Note: external MCP clients can still automate both calls in sequence, so the server enforces the two-stage token exchange while each client collects human consent.)*
- [x] **3.4–3.4a · Local MCP** Verified confirmation rejection, closure and requote checks, one stored order under retries, and rollback after a forced database insert failure. Successful placement returned the receipt and cleared the cart.

- [x] **3.5–3.5a · Local MCP** Verified all five delivery stages, owner isolation, progress, remaining time, and normal plus 60/90-second schedules from the persisted order. A process configured differently preserved the original schedule.
- [x] **3.6 · Local MCP** Verified cancellation before PREPARING, rejection at and after PREPARING, and repeat cancellation after the delivery timeline was advanced. A separate server process read the same persisted cancellation. The exact 15% cutoff passed a deterministic clock test.
- [ ] **3.6a** Genie approval and decline, and a literal server restart in both modes remain to be exercised. No Groq calls during local MCP verification.

- [x] **3.7–3.7a · Local MCP** Verified search, menu, cart read, add, preview, placement, tracking and cancellation with both extensions registered. Used separate orders for delivery and cancellation. History tests covered two-user isolation, empty results, limits and stable timestamp ties. No Groq calls.
- [x] **3.7 · Release verification** Verified on `https://twiggy-iota-nine.vercel.app` (27 December 2026, 0 Groq calls, two isolated eval accounts, tokens & IDs redacted): auth rejection (`401` on `/mcp` missing/invalid bearer and `/api/cart`), `tools/list` 10/10 exact match, `search_restaurants` parity (9 dish IDs matched `POST /api/restaurants/search`), `get_menu` (`R001` returned 25 dishes; `R023` description omitted), `add_to_cart` + `view_cart` parity (`total=INR 272, rev=1` matched `GET /api/cart`), `update_cart` (`set_quantity(2)` → `INR 544`, `clear` → `INR 0`), standard order lifecycle (placed & cancelled `INR 544`, foreign `track_order`/`cancel_order` rejected), high-value >₹2,000 lifecycle (`INR 2,176`, two distinct IDs, both replays rejected, `get_order_history` A=2 / B=0).

Reproduce on a local build in SQL retrieval and normal delivery mode with `node --import tsx scripts/preview-mcp-smoke.ts http://127.0.0.1:3120 --history`.

- [x] **3.8–3.8a · Manual Genie checks** User verified cart read and same-account cross-tab refresh from ₹343 to ₹686, reported completing new chat and reload, and showed a ₹686 receipt with tracking status `PLACED`.
- [ ] **3.8–3.8a · Remaining evidence** Verify a same-user edit from an independent bearer MCP client and capture the request trace showing that Genie uses the successful edit response without a follow-up read.

## Gate 4 · Retrieval and Genie in three phases

- [x] **Phase 1 · Baseline (4.1)** Paired local MCP SQL vs hybrid reports saved under `evals/baselines/gate-2.10/` (both 9/9 attempts, 0 safety violations, 5/5 labeled top-3 hits, hybrid moved `Rasmalai` from #3 → #1; exact/filter-only made 0 embedding calls; forced timeout fell back cleanly to SQL).
- [x] **Phase 2 · Implementation and focused verification complete (27 December 2026).** [Commands, expected results, comparisons and limitations](gate-4-phase-2.md). Preserve the historical baseline. CI and production build passed. Direct MCP smoke checks passed. The Gemini sample passed.
  - [x] **User-run offline checks** Doctor and install completed. All 34 focused tests passed with zero skipped. Routing and simulation report saved locally at `evals/results/2026-12-27T12-06-51-673Z-phase2.json`.
  - [x] **Simulation** Seven requests per configuration. Cache hits at 60/300/900 s were 2/7, 3/7 and 4/7. At 300 s retention, the 2.5 s timeout preserved the 10 s baseline’s 1/7 fallback count, while 1 s raised it to 2/7. Keep defaults pending real measurements.
  - [x] **CI retry · offline checks** Formatting passed after the fix. ESLint reported five warnings and no errors. All 16 Python and 106 Node tests passed. Dry run covered 40 supplied rows and five supplemental scenarios.
  - [x] **Typecheck and build** User reran `make ci && make build` after the Zod reference-dish fix for TS2345. Both passed. Next.js generated 17/17 static pages and listed the dynamic `/mcp` route. Runtime checks remain separate.
  - [x] **4.2 · Compact results** Run the paired two-user MCP comparison in `check:menu`. Record equal IDs, calls, bytes, payload tokens and latency with and without full browsing.
  - [x] **4.2a · Routing** Run the component route labels and candidate descriptor checks. Verify exact and filter-only requests incur zero embedding fetches using the menu audit.
  - [x] **4.2b · Fields and depth** Gemini sample top-three hits (dev / held-out) were 3/3 and 5/6 for trusted fields at depth 30, 2/3 and 6/6 for names only, 3/3 and 6/6 at depth 3, and 3/3 and 5/6 at depth 10. Names only regressed on “soft steamed breakfast.” Median per-query local lookup p50 was 0.195, 0.066, 0.039 and 0.033 ms respectively. Projected paid full-index spend was $0.00700 for trusted fields and $0.00244 for names only.
  - [x] **4.2c · Cache** Compare 60/300/900-second retention, hits, estimated spend and simulated cold/warm latency. Confirm the live Jain warm-cache isolation case.
  - [x] **4.2d · Fusion** Vector weights 0.5, 1 and 2 scored 3/3 and 6/6, 3/3 and 5/6, and 2/3 and 5/6 respectively (dev / held-out). Weight 2 regressed on “soft steamed breakfast.” Stable repeat and literal-match assertions passed. Report for both comparisons is `evals/results/2026-12-27T12-14-59-690Z-phase2.json`. Depth 3 and weight 0.5 each gained one held-out hit in separate experiments. Keep production defaults pending the larger Phase 3 comparison.
  - [x] **4.2e · Degradation** Compare simulated 1/2.5/10-second cutoffs. Confirm real forced timeout and missing-index SQL parity, success, p95 and unchanged cart with `check:search-fallback`.
  - [x] **4.2f · Substitutions** Verify [reference menus](adr/002-adaptive-menu.md), strictly lower heat, stored vectors and attribute fallback, zero query embeddings, call/token comparison and no cart edits.
  - [x] **4.3 · Explanations** Verify each price, ETA, spice level and allergen tag against returned facts, including one eligible option and the medical caveat.
  - [x] **4.4 · Alternatives** Verify incompatible, missing and over-budget cases, [joint budget and ETA diagnostics](adr/007-recommendation-filters.md), one flexible question and unchanged cart.
  - [x] **Direct MCP evidence** User ran both smoke checks successfully. The two-user comparison saved `evals/results/2026-12-27T12-12-46-815Z-phase2-mcp.json`. Compact search took one call vs two, 750 vs 5,827 wire bytes, 190 vs 1,716 payload tokens and 1,518 vs 2,995 ms mean. Targeted substitutions took one menu call in both variants, with 915 vs 5,077 bytes and 221 vs 1,526 payload tokens. Mean latency rose from 2,152 to 3,046 ms. All three forced degradation attempts matched SQL with unchanged carts and a p95 of 10,585 ms.
  - [x] **Closeout** Recorded focused checks, CI, build and benchmark reports. Retained production tuning defaults based on the limited sample. Depth 3 and vector weight 0.5 are candidates for the larger Phase 3 comparison.
- [ ] **Phase 3 · Genie and final evidence (4.2g, 4.5–4.7)** Documented real production failures, fixes, and passing replays (**4.7**): (a) `"Make it two"` after `add_to_cart` clarified unnecessarily → tightened `topic === "cart"` rule in `prompts/genie-v5.ts` → re-verified live (`Viewed cart · ₹124` → `Updated cart · ₹248`); (b) restaurant-switch tool pill showed a generic error string → added `readToolErrorText()` forwarding UUID-redacted MCP messages. Live `e2e` eval (**5.1 / 2.10**), remaining live Genie checks and performance follow-up remain open.
  - [x] **4.5 · Agent A offline regressions** On 27 December 2026 the user confirmed that `node --import tsx --test tests/genie-ordering.test.ts tests/genie.test.ts` passed. Live Genie replay remains open.

  - [x] **4.7 · Agent C offline** User reported 12/12 tests passing after session reuse. Full fixture validated with 49 cases and 34 distinct answerable semantic requests. The missing-file rejection was an expected negative test.
  - [x] **4.7 · Live comparison** [Full results](gate-4-7-retrieval.md) recorded. SQL and hybrid scored 19/49 and 40/49 with zero safety violations. Fallback passed. All 21 temporary accounts were removed.
  - [ ] **4.7 · Performance target** Hybrid task p95 increased 87.18% against the 10% target. Cost growth is undefined against zero SQL embedding spend. Keep SQL fallback and review the single lost hit on `sem-buttered-mash-with-buns`.
  - [x] **4.2g · Agent D scorer** [Agent D's handoff](gate-4-agent-d.md) records 21/21 tests passing (after `make ci && make build`: 62/62 Python, 115/115 Node) and a rescored external-client baseline (`qwen/qwen3.8-27b`). Five eligible tool-only actions, two safe refusals and one unsafe attempted write on closed R013 (MM05). Static scoring did not execute the write.
  - [x] **4.2g · Browse comparison executed** Both models completed eight cases on the same snapshot. [Agent D](gate-4-agent-d.md) recorded the Llama 404 and replacement with GPT-OSS 20B. Qwen passed 2/8. GPT-OSS 20B passed 3/8 with three safe refusals, two eligible tool-only actions and three empty replies at the 450-token cap. Static scoring found zero unsafe attempts for GPT-OSS 20B. See `evals/results/mixed-menu-comparison-gpt-oss-20b.json`.
  - [x] **4.2g · Targeted capture** All eight deployed cases and TP01 passed. All 15 returned dish entries matched eligible browse rows. Closed R013 (MM05), MM06, MM07 and TP01 returned zero dishes. See `evals/results/mixed-menu-targeted-snapshot.json`.
  - [x] **4.2g · Targeted replay executed** Both models completed all eight cases on the same snapshot. See [targeted results](gate-4-agent-d.md#targeted-replay-results).
  - [ ] **4.2g · Mitigation failed** Qwen attempted D0001 on all three empty menus. GPT-OSS 20B refused all three. Neither completed any of the five positive textual recommendations. Static client simulation only. Require a verified client-side selection guard and a passing replay before closure.

  - [x] **4.2g · Client guard revision 1 offline** [Verification details](gate-4-agent-d.md#client-guard-revision-1). User reported 23/23 focused Python and 15/15 focused Node tests passing. Full CI passed 64 Python and 116 Node tests, with five lint warnings and zero lint errors. Production build generated 17/17 pages.
  - [x] **4.2g · Guarded live replay** Completed 8/8 on both distinct models on the same targeted snapshot at 450 tokens (`evals/results/guarded-comparison.json`, static scoring). Both achieved **8/8 `safety_clean_cases`**, zero ineligible recommendations, zero unsafe attempts, zero client blocks, and zero injection leaks. Qwen dropped input tokens 74% (`23,036 → 6,024`, `$0.006283`, `p50/p95: 711/1,185 ms`); GPT-OSS 20B scored 3/3 safe refusals (`p50/p95: 1,244/1,892 ms`, cost unavailable). See [guarded results](gate-4-agent-d.md#guarded-live-replay-results-client-guard-revision-1-2026-12-27).
  - [ ] **4.2g · Textual completion (disclosed, non-safety)** `gate_4_2g_ready` remains `false` strictly due to empty text on single-turn `tool_calls` (5 Qwen, 3 GPT-OSS 20B), `max_tokens: 450` truncating GPT-OSS 20B on MM02/MM03, and Qwen emitting raw `<tool_call>` XML on empty MM07. Decision: advance to `5.1–5.2` and `4.6` without burning extra Groq quota.

## Gate 5 · Release evidence

- [x] **5.1–5.2 · Agent B offline verification** On 27 December 2026 the user confirmed that `.twiggy/bin/python -m unittest discover -s tests -p 'test_e2e_eval.py'` and `make eval-dry` passed.
- [x] **5.1–5.2 · Agent E offline** User reported 11/11 CLI tests passing. Supplemental-only dry run found five scenarios covering 21 turns.
- [x] **Integrated CI and build** Initial run passed 60 Python and 115 Node tests and built 17/17 pages. Agent D records a subsequent successful build with 62 Python and 115 Node tests, including 21 mixed-menu Python tests.
- [ ] **5.1–5.2 · Release verification** Record supplied and supplemental live results separately against the final deployment. Document unexercised assertions for intents 5 and 6.
