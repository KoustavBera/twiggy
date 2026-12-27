# Twiggy Genie — Architecture

Twiggy Genie uses a **single Next.js App Router (TypeScript / Node.js 22) deployment** to host the Genie web app, the Commerce REST API, and the remote Streamable HTTP MCP server at `/mcp`. Both external MCP assistants and Genie call the exact same shared commerce services backed by Supabase Auth and PostgreSQL (Drizzle ORM + pgvector).

![Twiggy v1 architecture](docs/twiggy-v1.svg)

> This root file is the **single authoritative architecture reference**. [docs/architecture.md](docs/architecture.md) redirects here so documentation cannot drift. Detailed decisions live in [docs/adr/](docs/adr/).

## 1. Component ownership & state boundaries

A core design rule is strict separation between **commerce state** (authoritative, server-owned, LLM-independent) and **conversation state** (Genie-owned, optional, isolated from commerce tools).

| Component | Location | Responsibility | State owned |
| --- | --- | --- | --- |
| Remote MCP server | `backend/mcp/server.ts`, `app/mcp/` | Streamable HTTP at `/mcp`, strict Bearer-only auth, Zod-validated I/O, compact structured outputs + concise summaries | Stateless (delegates to commerce services) |
| Commerce API & shared services | `backend/commerce/`, `app/api/` | Eligibility, hybrid/SQL search, adaptive menus, cart revisions, transactional previews/orders, ETA, delivery simulation, cancellation | Stateless (reads/writes PostgreSQL) |
| Supabase Auth & PostgreSQL | `backend/db/`, Drizzle schemas in `twiggy_private` | User identities, private profiles, catalogue (120 restaurants, 3,000 dishes), pgvector embeddings, carts, active order constraints, confirmations, orders, LangGraph checkpoints, chat history | Authoritative domain state + separate Genie thread state |
| Genie orchestration | `backend/genie/`, `prompts/genie-v5.ts`, `app/api/chat/route.ts` | LangGraph.js graph with one configurable Groq model (`openai/gpt-oss-120b` default), typed single-turn decisions, code-enforced approvals, deterministic result presentation, optional Mem0 soft-taste hints | Per-thread search/approval checkpoints (`twiggy_private`, RLS) + optional Mem0 opaque `tgm_*` soft preferences |
| Web frontend | `frontend/`, `app/` | Streaming AI SDK chat, expandable redacted tool-call trace, slide-over live cart drawer, preview/approval controls, settings & orders views, in-memory SWR cache | Transient UI state + in-memory cache wiped on logout/`401` |
| Evaluation harness | `evals/`, `scripts/`, `tests/` | Direct model-free MCP contract tests, SQL vs. hybrid retrieval comparisons, live M6 E2E runner, offline unit tests | Timestamped reports (`evals/baselines/` tracked; `evals/results/` gitignored) |

**Key boundary guarantees:**
- Commerce works completely with the Genie LLM and Mem0 disabled.
- Direct MCP clients never depend on LangGraph, Groq, or Mem0.
- Genie memory and checkpoint state are never exposed through commerce tools, and credentials are never checkpointed.
- Conversation transcripts (`GET/PATCH/DELETE /api/conversations`, migration `0009`) store only user text and successful assistant replies (masking UUIDs and common credential patterns) under a thread lock; deleting a chat deletes its transcript and LangGraph checkpoints without affecting preferences, orders, or saved tastes.

## 2. Authentication, session handling & user isolation

Every user-scoped operation derives identity exclusively from verified Supabase credentials—never from tool arguments or request bodies.

- **External MCP & automated evals (`/mcp`):** Strictly `Authorization: Bearer <token>` only (never reads cookies). `POST /api/eval/token` is cookie-free and mints an isolated fresh Supabase user and private profile per call (two identical requests create two distinct users), returning `{"token":"..."}`.
- **Browser sign-in:** Supports password auth (`POST /api/auth/login`, `POST /api/auth/signup`) and Supabase OAuth PKCE (`GET /api/auth/oauth?provider=google|github`). `@supabase/ssr` stores sessions in `httpOnly`, `SameSite=Lax` cookies (`secure` in production, chunked past 3,180 bytes). Root `proxy.ts` refreshes expiring tokens on page routes while skipping `/mcp`, `/api/*`, and static assets.
- **Browser API boundary:** `GET /api/auth/session` hydrates safe user/profile metadata without exposing raw access or refresh tokens to browser JavaScript. `POST /api/auth/logout` enforces same-origin CSRF checks, revokes the session, and clears `sb-*` cookies. `/api/profile`, `/api/chat`, `/api/cart`, `/api/restaurants/search`, and the allowlisted `POST /api/mcp/call` BFF proxy (`view_cart`, `add_to_cart`, `update_cart`, `preview_order`, `place_order`, `track_order`, dispatched in-process) use `verifyRequestIdentity()`: explicit `Authorization: Bearer` headers never fall back to cookies, and non-GET/HEAD cookie requests enforce same-origin CSRF checks (`403`).
- **Owner isolation:** Profiles, carts, previews, orders, conversations, and LangGraph checkpoints are scoped by the verified Supabase user ID with database foreign keys and RLS on `twiggy_private` tables. Missing and foreign order IDs return the identical `order_not_found` error to avoid leaking existence. Cross-user carts, previews, orders, and chat UUIDs are rejected.

## 3. Shared SQL eligibility, totals, ETA & prompt-injection defense

All filtering happens in SQL inside `backend/commerce/checks.ts` **before** any ranking or vector similarity scoring. Rating, relevance, or semantic similarity can never override a hard constraint.

- **Constraint monotonicity:** Effective constraints combine the saved profile (`city`, `diet`, `allergens`, default `budget`, optional `address`) with any stricter request constraints (`diet`, `exclude_allergens`, `max_total`, `max_eta_minutes`). Requesting a weaker diet than the saved profile is rejected (`OrderingConstraintError`).
- **Diets:** `jain` (veg + `jain_friendly = true`) ⊂ `veg` (`veg`) ⊂ `eggetarian` (`veg`, `egg`) ⊂ `nonveg` (`veg`, `egg`, `nonveg`).
- **Allergens:** Excludes any dish tagged with the caller's saved or requested tags from the 7 catalogue tags (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`). Responses explicitly clarify that "no listed allergen tags" is **not** a medical guarantee.
- **Closed restaurants & availability:** Only `is_open = true` restaurants (111 open, 9 closed in v1) and dishes in the caller's city are eligible for targeted recommendations and orders.
- **Prompt-injection resistance:** Catalogue `description` fields (including adversarial records like `R023`) are treated strictly as untrusted data and excluded from search matching, embeddings, and model-facing tool outputs.
- **Totals & ETA:** Cart totals sum catalogue unit prices × positive integer quantities (server-recomputed on every write, preview, and placement). Explicit `max_total` and `max_eta_minutes` caps are inclusive. ETA is `ceil(prep_minutes + Haversine travel minutes)` using a 6,371 km Earth radius and `20 km/h` speed in `backend/commerce/checks.ts` (note: `.env.example` lists placeholder `DELIVERY_SPEED_KMH=25`, which is not currently read by `checks.ts`). A single-restaurant cart uses the max `prep_minutes` across parallel dishes. City-only profiles fall back to fixed city centroids:

| City | Latitude | Longitude |
| --- | ---: | ---: |
| Bengaluru | 12.9716 | 77.5946 |
| Mumbai | 19.0760 | 72.8777 |
| Delhi | 28.6139 | 77.2090 |
| Hyderabad | 17.3850 | 78.4867 |
| Chennai | 13.0827 | 80.2707 |
| Pune | 18.5204 | 73.8567 |

## 4. Conditional hybrid retrieval, fallback & adaptive menus

See [ADR 001](docs/adr/001-conditional-hybrid-retrieval.md), [ADR 002](docs/adr/002-adaptive-menu.md), and [ADR 007](docs/adr/007-recommendation-filters.md).

- **Two modes behind identical contracts:** `RETRIEVAL_MODE=sql` (keyword + weighted ranking baseline, zero embedding dependency) and `RETRIEVAL_MODE=hybrid` (active on Vercel Production with 3,000 Gemini `gemini-embedding-001` 384-dim vectors in `twiggy_private.dish_embeddings`, index version `gemini-embedding-001:v1beta:gemini-api-384:dish-v1`). Embeddings encode only trusted structured fields (`dish-v1`: name, cuisine, veg type, Jain flag, spice level)—never restaurant prose, prices, or allergens.
- **Deterministic routing (zero LLM calls):**
  - `filter-only` (no query text) and `exact` (catalogue labels, ordinary keywords, negated requests, unrecognized words) **skip embeddings completely**, even when results are empty.
  - `semantic` (descriptive vocabulary or `preference`) and `mixed` (named phrase + remaining descriptive terms) run SQL keyword retrieval and query-vector lookup concurrently.
- **SQL-first fusion:** Mixed searches keep required whole-word literal terms. pgvector ranks eligible dish IDs by cosine distance. Up to 30 keyword and 30 vector candidates merge by dish ID via equal-weight Reciprocal Rank Fusion (`k = 60`), breaking ties by `restaurant_id` then `dish_id`. Weighted SQL baseline scores: keyword relevance `60`, rating `15`, preferred spice `10` (omitted when unset), price `8` (`1/(1+price/500)`), ETA `7` (`1/(1+eta/60)`).
- **Per-instance query vector cache:** Bounded LRU cache (256 entries, 5-minute TTL) keyed by index version + normalized query text, coalescing concurrent misses. Vectors are shared across users, while SQL eligibility is **always** freshly computed per caller.
- **Degraded SQL fallback:** If query embedding times out/fails or no vectors exist for eligible candidates, search returns eligible SQL keyword results with `_meta["twiggy/retrieval"]` reporting `source: "sql"` and `degraded: true` plus a visible fallback note. Cart state is never mutated and hard constraints never weaken.
- **Adaptive `get_menu` (Option C):** Bare `{"restaurant_id":"R001"}` browses all dishes in ID order with per-caller `eligible` and `exclusion_reasons` flags (closed restaurants show no orderable dishes). Adding a query or filter switches to targeted mode (up to 3 eligible matches). Passing `reference_dish_id` (plus optional `milder: true` for strictly lower spice) performs same-restaurant substitution using stored reference vectors in hybrid mode (zero query embeddings) with automatic attribute fallback in SQL mode or when vectors are missing. Inside Twiggy Genie, raw `get_menu` dishes, `eligible`, and `exclusion_reasons` **never** reach the LLM—`present()` deterministically filters `eligible === true` (`tests/genie-mixed-menu.test.ts`). External MCP client mixed-menu behavior is tested separately by `evals/mixed_menu_eval.py` ([docs/gate-4-agent-d.md](docs/gate-4-agent-d.md)).
- **Joint empty-result diagnostics:** When search/menu returns zero eligible rows, an optional `required_changes` field suggests hypothetical feasible `max_total` and/or `max_eta_minutes` taken together from a single real matching row—never combining minima across different dishes, and never modifying state.

## 5. Cart revisions, transactional confirmations & second approval

See [ADR 003](docs/adr/003-cart-actions.md), [ADR 004](docs/adr/004-view-cart.md), and [ADR 005](docs/adr/005-checkout-confirmation.md).

- **Shared cart schema & single-mutation efficiency:** `view_cart`, `add_to_cart`, `update_cart`, `GET /api/cart`, and `POST /api/cart` share one commerce service and response shape. `add_to_cart` increments quantity; `update_cart` supports `set_quantity`, `remove`, `swap` (atomic quantity transfer/merge; preserves cart on failure), and `clear`. Successful mutations return the updated cart snapshot immediately so clients do not need a redundant follow-up `view_cart`.
- **Order-scoped constraints & revisions:** Explicit `constraints` passed on `add_to_cart` follow the active cart across authenticated clients and reset on `clear`, removing the last line, or successful placement. Saved profile constraints remain enforced even after clearing. Optional `idempotency_key` deduplicates identical retries for the same user and rejects argument mismatches. Every committed cart edit increments `cart_revision` and revokes active previews in the same Drizzle transaction.
- **Read-time revalidation:** `view_cart` recomputes restaurant closure, dish availability, diet, and allergen warnings on every read even if `cart_revision` is unchanged, setting `can_checkout: false` without altering stored items.
- **Blocked edit alternatives:** Rejected quantity changes and swaps can return up to 3 feasible same-restaurant alternatives in `_meta["twiggy/cart_error"].alternatives` (checked against the whole proposed cart and active caps).
- **Preview & confirmation state machine:**
  1. `preview_order` locks and revalidates the entire cart against current catalogue prices, availability, ETA, and delivery destination. Valid previews persist a single-use stage-1 UUID confirmation bound to `(user_id, cart_revision, total, stage, expires_at)` with `PREVIEW_TTL_SECONDS=300` (expired at and after the exact stored timestamp). Invalid carts receive no ID.
  2. Orders `<= ₹2,000` (standard path): `place_order({ confirmation_id })` atomically verifies the preview, rechecks cart/price/closure/destination under the cart lock, consumes the UUID, inserts **at most one** `PLACED` order, revokes sibling previews, and clears the cart. Any database error rolls everything back together.
  3. Orders **strictly above ₹2,000** (`>= ₹2,001`, `HIGH_VALUE_THRESHOLD_INR=2000`): the first `place_order` call atomically consumes stage-1 UUID and returns `additional_confirmation_required` with a **distinct stage-2 UUID** bound to the same preview and original expiry—creating **zero orders** and keeping the cart intact. Replaying stage-1 fails. Only a subsequent `place_order` with the valid stage-2 UUID creates the order once.
  4. **Trust boundary:** Confirmation IDs prove a server-issued preview sequence and prevent stale/reused/forged/cross-user placement, even under concurrent retries. The server cannot infer human consent from an external MCP client that chooses to automate both calls; each client is responsible for collecting explicit user consent before each call. Genie enforces separate explicit user approvals in code and strips confirmation UUIDs from model prompts, rendered replies, and raw UI traces.

## 6. Delivery simulation, tracking & cancellation

See [ADR 006](docs/adr/006-order-lifecycle.md).

- **On-demand clock computation (no background worker):** Placement persists `placed_at`, `expected_delivery_at`, `eta_minutes`, and simulation metadata. `track_order` computes the live stage from the server clock:

| Stage | Progress start | Cancellation allowed? |
| --- | ---: | --- |
| `PLACED` | 0% | Yes |
| `ACCEPTED` | 5% | Yes |
| `PREPARING` | 15% | **No** (`cancellation_closed`) |
| `OUT_FOR_DELIVERY` | 70% | **No** (`cancellation_closed`) |
| `DELIVERED` | 100% | **No** (`cancellation_closed`) |

- **Normal & accelerated demo modes:** `ORDER_SIMULATION_MODE=normal` uses the computed ETA; `ORDER_SIMULATION_MODE=demo` with `DEMO_DELIVERY_SECONDS` in `60..90` accelerates newly placed orders while preserving the original ETA estimate. Existing orders retain the schedule stored at placement even if environment settings change later.
- **Persistent cancellation:** `cancel_order` recomputes status under the order lock and rejects from `PREPARING` onward (returning `cancellation_closed` plus current status). Allowed cancellations persist `cancelled_at`, set remaining seconds to `0`, and override the simulated clock permanently across restarts and repeated calls.
- **Order history:** `get_order_history` returns owner-scoped order summaries ordered by `placed_at DESC, order_id DESC` (`limit` 1–50, default 10), omitting delivery addresses and confirmation IDs.

## 7. Genie orchestration, memory & UI caching

See [ADR 008](docs/adr/008-genie-orchestration.md).

- **LangGraph.js execution flow:** `POST /api/chat` verifies identity, connects to the configured MCP server with the user's token, and runs a compiled graph using `prompts/genie-v5.ts`. The Groq model produces one structured decision per turn (`greet`, `acknowledge`, `clarify`, `search`, `browse_menu`, `find_substitute`, `view_cart`, `add_to_cart`, `update_cart`, `preview_order`, `confirm_pending`, `decline_pending`, `track_order`, `cancel_order`, `get_order_history`, `save_preference`). TypeScript validates heat phrases/preferences against actual user text, merges active search filters, enforces `pendingApproval` transitions (`order_preview`, `cancel_order`, `restaurant_switch`, `budget_overrun`), executes MCP tools, and renders verified facts (diversifying restaurants, omitting raw `(Rxxx)` IDs from prose).
- **Confirmation ID privacy:** `summarizeThreadForModel()` strips `confirmationId` and internal approval args. `app/api/chat/route.ts` and `frontend/tool-activity.tsx` redact UUIDs from streamed outputs, errors (`readToolErrorText()`), and traces.
- **Optional Mem0 personalization (`backend/genie/memory.ts`):** When `MEM0_API_KEY` is set, saves only durable soft tastes (`preferred_spice`, `preference`) with `infer: false` under an opaque SHA-256 `tgm_*` key. Hard constraints, budgets, and personal data are rejected. Recall runs only on new open-ended searches (`use_memory: true`), never overrides explicit filters, emits non-checkpointed `data-memory` events, and degrades cleanly when disabled or timed out.
- **Telemetry & UI caching:** `app/api/chat/route.ts` streams per-call `tool-input-available` / `tool-output-available` (or `tool-output-error`) events plus `data-usage` (`model`, `inputTokens`, `outputTokens`, `totalTokens`, `toolCalls`, `toolLatencyMs`) consumed by `evals/e2e_eval.py` (which enriches cart/preview items from `data/dishes.json`, distinguishes `attempted_unsafe_actions` from `safety_violations`, and emits separate `supplied_summary` / `supplemental.summary` blocks via `evals/runner.py` flags `--supplied-only`, `--supplemental-only`, and `--fixture`). `frontend/client-cache.ts` keeps an in-memory SWR cache (`session`, `orders`, `recentChats`) with epoch-guarded invalidation (no `localStorage` of user data), and `backend/db/client.ts` caches `supabase-ca.crt` with a `globalThis`-scoped `postgres` pool (`max: 3`, `idle_timeout: 20`; CLI scripts pass `{ pooled: false }`).

## 8. MCP tool surface (8 required + 2 extensions)

| Tool | Type | Purpose |
| --- | --- | --- |
| `search_restaurants` | Required | Filtered SQL/hybrid discovery (`query`, `cuisine`, `diet`, `exclude_allergens`, `max_total`, `max_eta_minutes`, `min_rating`, `min_spice`, `max_spice`, `preferred_spice`, `dish_type`, `sort_by`, `preference`, `limit`); returns grouped eligible dishes + optional `required_changes` on empty results |
| `get_menu` | Required | Adaptive restaurant menu: full browse with per-caller eligibility flags, targeted filtered search, or same-restaurant `reference_dish_id` (+ optional `milder: true`) substitution |
| `add_to_cart` | Required | Increment dish quantity (`dish_id`, `quantity`), optional `constraints`, `allow_restaurant_switch`, `allow_budget_overrun`, `idempotency_key`; returns full cart snapshot |
| `view_cart` | Required | Read authenticated cart (`{}`), recomputing live availability/constraint warnings without changing revision |
| `preview_order` | Required | Revalidate and lock cart; issue expiring stage-1 confirmation ID (300 s TTL) and flag `double_confirmation_required` above ₹2,000 |
| `place_order` | Required | Consume valid confirmation ID; standard path (`<= ₹2,000`) places once; high-value path (`> ₹2,000`) exchanges stage-1 for stage-2 ID on first call and places once on second |
| `track_order` | Required | On-demand stage, progress %, remaining seconds, original ETA, and cancellation eligibility (`order_id`) |
| `cancel_order` | Required | Owner-scoped cancellation strictly before `PREPARING`; persists cancelled state permanently (`order_id`) |
| `update_cart` | Extension | `set_quantity`, `remove`, `swap` (atomic), and `clear`; returns cart snapshot, revokes active previews, and suggests feasible alternatives on blocked edits ([ADR 003](docs/adr/003-cart-actions.md)) |
| `get_order_history` | Extension | Bounded newest-first order summaries for the authenticated user without addresses or confirmation IDs ([ADR 006](docs/adr/006-order-lifecycle.md)) |

## 9. Related documents

- [README](README.md) · [Demo & walkthrough guide](docs/demo-guide.md) · [Roadmap](docs/roadmap.md) · [Checklist](docs/checklist.md)
- [ADR 001: Conditional hybrid retrieval](docs/adr/001-conditional-hybrid-retrieval.md) · [ADR 002: Adaptive menu](docs/adr/002-adaptive-menu.md) · [ADR 003: Cart actions](docs/adr/003-cart-actions.md) · [ADR 004: View cart](docs/adr/004-view-cart.md)
- [ADR 005: Checkout confirmation](docs/adr/005-checkout-confirmation.md) · [ADR 006: Order lifecycle](docs/adr/006-order-lifecycle.md) · [ADR 007: Recommendation filters](docs/adr/007-recommendation-filters.md) · [ADR 008: Genie orchestration](docs/adr/008-genie-orchestration.md)
