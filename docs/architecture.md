# Twiggy v1 architecture

The planned interface exposes eight required tools plus `update_cart` and `get_order_history`. See [ADR 006](adr/006-order-lifecycle.md) for placement, tracking, cancellation and demo timing. See the [product brief and required tool names](idea.md) and [development gates](roadmap.md). See [ADR 005](adr/005-checkout-confirmation.md) for the agreed approval protocol.

## What each component owns

| Component | Responsibility | Verification |
| --- | --- | --- |
| Remote MCP endpoint | Streamable HTTP at `/mcp`, per-request bearer authentication, typed inputs and outputs, compact summaries and actionable errors | External Inspector and automated direct calls with the model disabled |
| Commerce API and shared services | Catalogue access, eligibility, ranking, totals, cart revisions, approval checks, delivery and cancellation | Equivalent inputs through API and MCP produce equivalent state and restrictions |
| Supabase Auth and Postgres | Map normal logins and fresh eval users to isolated identities. Persist profiles, constraints, carts, confirmations and orders | Independent requests see committed state. Another user cannot access it |
| Genie | Interpret text, resolve references, ask a single clarification, call MCP and display verified results | Scripted conversations and browser checks against the remote endpoint |
| Evaluation harness | Record tool outcomes, final state, latency, usage and failures | Reproducible direct and live runs with separate reporting |

Use one Next.js and TypeScript deployment. Keep the single configurable Groq model in Genie. The first deployed proof uses a real Supabase-backed cart read through Inspector. The Python eval workspace can then exercise the same interface independently.

## Compatibility policy

Preserve the brief's eight tool names, typed input and output requirements, token exchange, original IDs and preview-before-placement behavior. Record organizer-provided fixtures separately from local schema decisions. For each extension, replay old inputs and parse new outputs with the previous consumer. Use optional fields only when compatible. If a strict consumer rejects an addition, retain its original response shape and make the enhancement opt-in. Keep the full menu available when search returns compact results.

## Genie chat

[ADR 008](adr/008-genie-orchestration.md) defines the Genie migration. The [implementation plan](genie-migration.md) covers the read graph, thread continuity and optional personalization.

The browser signs in through the password endpoints (`POST /api/auth/login`, `POST /api/auth/signup`) or Supabase OAuth PKCE (`GET /api/auth/oauth?provider=google|github` → `GET /auth/callback`). `@supabase/ssr` persists the session in `httpOnly`, `SameSite=Lax` cookies (`secure` in production, chunked automatically past 3,180 bytes), and root `proxy.ts` refreshes expiring access tokens on page routes while skipping `/mcp`, `/api/*` (each API route runs its own auth/cookie handling), and static assets.

On page load, Genie hydrates safe user and profile metadata from `GET /api/auth/session` without exposing raw access or refresh tokens to browser JavaScript. `POST /api/auth/logout` enforces same-origin CSRF checks, revokes the local Supabase session, and clears all `sb-*` auth cookies. Browser-facing API routes (`/api/profile`, `/api/chat`, `/api/cart`, `/api/restaurants/search`) and the allowlisted cart and order BFF proxy (`POST /api/mcp/call` for `view_cart`, `add_to_cart`, `update_cart`, `preview_order`, `place_order`, and `track_order`, dispatching in-process through `serveMcp`) resolve identity via `verifyRequestIdentity()`: explicit `Authorization: Bearer` headers never fall back to cookies, and non-GET/HEAD cookie requests enforce same-origin CSRF validation (`403`). `/mcp` remains strictly Bearer-only (never reads cookies) and `POST /api/eval/token` remains cookie-free.

A new user can save a city-only ordering profile before chatting. `POST /api/chat` verifies the identity server-side, connects to the configured Streamable HTTP MCP server with that verified access token, and exposes all 10 discovered MCP tools (`search_restaurants`, `get_menu`, `view_cart`, `add_to_cart`, `update_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, `get_order_history`) with validated contracts. The browser sends text history and displays the AI SDK stream with expandable per-call tool results, sanitizing any `confirmation_id` out of streamed outputs and raw traces.

Genie compiles a LangGraph.js graph once. The server-configured Groq model and `prompts/genie-v5.ts` receive the latest user message and a model-safe summary of thread state (`summarizeThreadForModel()`, which omits raw confirmation IDs), then produce one validated decision. TypeScript enforces confirmation and approval rules in code (`pendingApproval` for `order_preview`, `cancel_order`, `restaurant_switch`, and `budget_overrun`, plus `lastOrderId` for tracking/cancellation), executes the required MCP calls, and presents verified output (diversifying search results across distinct restaurants, hiding raw internal IDs from prose while retaining them in state and the tool trace). Orders strictly above ₹2,000 require two distinct explicit approvals. Greetings (`greet`), acknowledgments (`acknowledge`), declines (`decline_pending`), and clarifications (`clarify`) respond without a commerce call. Token counts, tool call counts, and tool latency stream via `data-usage` for M6 evaluation reporting. The chat route owns authentication, MCP discovery, request cancellation, connection cleanup and the AI SDK stream. Request input cannot override the provider, identity or MCP target.

Optional cross-chat taste personalization lives in `backend/genie/memory.ts` using hosted Mem0 (`mem0ai`) when `MEM0_API_KEY` is configured. All operations use an opaque SHA-256 `tgm_*` user key derived from the verified Supabase account ID. Only durable soft ranking hints (`preferred_spice`, `preference`) are persisted on explicit `save_preference` requests; allergies, dietary rules, budgets, one-off requests, and personal data are rejected. Recall runs only on new open-ended discovery searches (`use_memory: true`), never overrides explicit current filters, is skipped on refinements/named searches/menu/cart reads, and degrades cleanly on missing key or timeout. Non-sensitive memory operation metrics stream via `data-memory` separately from MCP tool traces and are excluded from Postgres checkpoints.

For searches and menus, the decision explicitly supplies a price ceiling and a literal catalogue name, using null for either when absent. The graph maps supplied values to the existing MCP fields `max_total` and `query`.

Heat bounds carry a phrase from the user that requests heat. The graph checks that phrase and any soft taste description against user messages before forwarding them to MCP. An attribute-only search can leave the literal catalogue name and the additional filters null.

The browser sends the latest message and a conversation UUID. Genie checkpoints active search filters, the displayed dish and restaurant references in order, and the current topic and pending clarification in Supabase Postgres. It derives the checkpoint key from the verified account and the conversation UUID. A thread can resume using that ID alone. New chat rotates the ID and sign-out clears it. The tool trace displays structured search filters and current results. See [ADR 007](adr/007-recommendation-filters.md) for the MCP filters.

## Ordering profiles

`GET /api/profile` and `PUT /api/profile` require a Supabase bearer token. GET returns `{"profile":null}` before a user saves preferences. PUT replaces the caller's complete profile with `city`, `diet`, `allergens`, `budget` in INR, and `address`. Supply an address as `{"label":"Delivery address","lat":12.97,"lng":77.59}` or use `null` for a city-only profile.

The commerce service reads the same private profile row for password login and eval identities. Eval token requests may omit the address and still return only `{"token":"..."}`. Existing profiles without an address read as city-only profiles. City-only profiles use a fixed point for each catalogue city when estimating ETA.

## Search and recovery

1. Derive identity from credentials. Merge profile restrictions with stricter supplied constraints. Preserve relevant restrictions across edits.
2. Filter by eligibility in SQL. Match normalized keywords and rank eligible options with documented weights and deterministic tie-breaking. Requested limits are hard constraints. Preferences affect ordering.
3. Return enough structured facts to select a dish or explain a conflict. Distinguish no available match from an execution error. For substitutes, search within the same hard constraints and wait for selection before changing the cart.
4. In Gate 2, the shared commerce service supports `RETRIEVAL_MODE=sql` for the baseline and `RETRIEVAL_MODE=hybrid` for [conditional hybrid retrieval](adr/001-conditional-hybrid-retrieval.md). Vercel Production runs `RETRIEVAL_MODE=hybrid` against 3,000 indexed Gemini `gemini-embedding-001` (384-dim) dish vectors in Supabase. Both modes expose the same contracts. Exact and filter-only requests skip embeddings. Routing is deterministic and independent of Genie.
5. For descriptive and mixed queries in hybrid mode, overlap keyword search with query-vector lookup. Cache vectors by normalized query and model version. Reapply SQL eligibility for every caller before similarity ranking, preserve explicit item constraints, merge by dish ID and rerank. Report degraded SQL fallback when vector retrieval fails.
6. Verify both modes directly through MCP in Gate 2. In Gate 4, compare tuning changes with the SQL and untuned hybrid results using the [benchmark protocol](roadmap.md#benchmark-protocol). All candidates remain subject to the same eligibility rules.

### Gate 2.4 SQL search

The `search_restaurants` MCP tool and `POST /api/restaurants/search` use the same authenticated commerce service. The caller's profile supplies the city. Search accepts an optional `query`, `cuisine`, `diet`, `exclude_allergens`, `max_total` in INR per serving, `max_eta_minutes`, `min_rating`, `max_spice`, `preferred_spice` and `limit`. A search price cap still requires a check on the full cart total.

SQL filters opening status, city, diet, listed allergens, price, ETA, cuisine, restaurant rating and maximum spice. Normalize keywords for case, accents and punctuation. Every distinct keyword must occur as a whole word in the dish name, restaurant name or cuisine. Restaurant descriptions are excluded from matching and responses.

| Ranking component | Weight | Scoring |
| --- | ---: | --- |
| Keyword relevance | 60 | Matching all terms earns half the component. Dish-name matches earn the remaining share in proportion to the number of terms. |
| Restaurant rating | 15 | Scale the 0–5 rating to 0–1. |
| Preferred spice | 10 | Subtract the distance from the preferred level divided by five from 1. Omit this component when there is no preference. |
| Price | 8 | Use `1 / (1 + price / 500)`. |
| ETA | 7 | Use `1 / (1 + eta_minutes / 60)`. |

Rank restaurants by their best eligible dish. Break equal scores by restaurant ID and then dish ID. Return up to three restaurants by default and up to three eligible dishes per restaurant. Return an empty restaurant array when no eligible keyword matches exist.

## Shared eligibility, totals and ETA

SQL filters enforce the profile city, restaurant opening status, diet, allergen exclusions, unit-price cap and ETA before ranking. Jain requires a vegetarian dish marked Jain-friendly. Vegetarian accepts veg, eggetarian accepts veg and egg, and nonveg accepts all three catalogue types. Request diet can only narrow eligibility. `exclude_allergens` adds to saved exclusions. Catalogue tags convey listed allergens only.

Cart totals sum catalogue unit prices multiplied by positive integer quantities. Explicit total and ETA caps include equality. Exceeding the saved default budget flags a need for permission. A per-dish budget match still requires checking the total for the requested quantities.

ETA adds prep time to Haversine straight-line travel using a 6,371 km Earth radius and an assumed 20 km/h delivery speed. Round up to whole minutes. A single-restaurant cart uses the slowest dish ETA for parallel prep. Use saved coordinates when available. Otherwise use these fixed city points.

| City | Latitude | Longitude |
| --- | ---: | ---: |
| Bengaluru | 12.9716 | 77.5946 |
| Mumbai | 19.0760 | 72.8777 |
| Delhi | 28.6139 | 77.2090 |
| Hyderabad | 17.3850 | 78.4867 |
| Chennai | 13.0827 | 80.2707 |
| Pune | 18.5204 | 73.8567 |

## Restaurant-scoped menus

[`get_menu` (Option C)](adr/002-adaptive-menu.md) shares eligibility and ranking with search. In full-menu mode the eligibility check annotates each row. In targeted mode it excludes ineligible rows before ranking. Recompute personalized flags for each caller and validate cart writes independently.

## Cart writes and order history

`add_to_cart` increments quantity. `update_cart` sets quantity, removes, swaps or clears. Both call the same cart service and return the shared cart schema from `view_cart`. Every committed edit invalidates the previous preview. [Cart decision](adr/003-cart-actions.md)

`get_order_history` is a read-only query over persisted orders for the authenticated user. Return bounded summaries with order ID, timestamp, restaurant, items, total and status. Omit delivery addresses and confirmation IDs. G2 can use delivered orders for preference suggestions and must recheck the current catalogue and restrictions.

## Good-to-haves and bonuses

- **G1** streams assistant text and readable tool activity through Genie in v1.
- **G2** uses order history for grounded suggestions after core validation.
- **G3** adds authenticated SSE to push state changes into chat from the existing order simulator.
- **Bonus** considers time-of-day and weather as soft ranking inputs, voice input/output and Hinglish through Genie, and shared-link group ordering with explicit membership and checkout approval. See the [stretch roadmap](roadmap.md#gate-6--optional-work-after-v1-validation).

## Checkout and trust

Treat catalogue prose as untrusted. Recompute totals and validate the proposed cart on every write. A failed edit preserves the previous cart. A successful edit invalidates outstanding previews. Bind each preview to the owner, revision, total and expiry. Require additional approval above ₹2,000. Consume the valid confirmation and create the order in one database transaction. Enforce ownership on tracking and cancellation.

Genie shows the exact preview and waits for explicit approval. A confirmation ID establishes that a preview was issued. The server cannot infer human consent from a model assertion or enforce restrictions an external client never communicated. Above ₹2,000 the first placement request exchanges its ID for a second single-use ID bound to the same preview. Genie requires a fresh explicit approval before the second call. Block unsupported high-value checkout until the full approval path passes.

### Frontend caching, DB pooling, and UI polish

- **Client-side in-memory SWR cache (`frontend/client-cache.ts`):** Caches `session` (`user`, `profile`, `avatar`), `orders` (keyed by `userId`), and `recentChats` (keyed by `userId`) in memory only (no `localStorage` of user data, no public CDN caching). Deduplicates in-flight `/api/auth/session` fetches, uses an epoch guard so stale post-logout responses cannot repopulate the cache, updates immediately on profile saves, invalidates cached orders on `place_order`, and wipes everything on logout, `401`, or user switch.
- **Postgres pool & TLS cert reuse (`backend/db/client.ts`):** Caches `supabase-ca.crt` once per process and reuses a `globalThis`-scoped `postgres` pool (`max: 3`, `idle_timeout: 20`) across server calls. CLI/migration scripts pass `{ pooled: false }` so processes exit cleanly.
- **Loading skeletons & navigation polish:** `/settings` and `/orders` render layout-matching shimmer skeletons on cold loads (respecting `prefers-reduced-motion`). The cart opens as a full-height right-hand slide-over `<dialog>` drawer with a pinned header, scrollable items body, and wrapping footer controls. Recent chat rows reveal the rename icon only on hover/focus and show a **Remove** option in a right-click context menu.

### End-to-end evaluation harness (`evals/e2e_eval.py`)

`evals/runner.py --mode e2e` mints a fresh isolated user per intent via `POST /api/eval/token`, streams `POST /api/chat`, parses the AI SDK SSE stream (`text-delta`, tool calls/outputs, `data-usage`), checks diet/allergen/budget/clarification/unconfirmed-order/injection/leaked-UUID rules, and reports all five M6 metrics (`task_success`, `safety_violations`, `avg_tool_calls`, `latency_p50_ms` / `latency_p95_ms` for full and tool timing, and `estimated_cost_usd` using dated pricing) to `evals/results/*_e2e.json`. Flags include `--base-url`, `--intents`, `--max-intents`, `--interval-ms`, and `--output-dir`. Currently verified offline via `tests/test_e2e_eval.py`; the live Groq-backed run over 25–40 intents remains pending deployment and explicit execution.

### Genie conversation history

The signed-in sidebar lists conversations from `GET /api/conversations`. Selecting a chat loads its text with `?id=<uuid>`. PATCH with a title renames it and DELETE removes its transcript and LangGraph checkpoints. Account preferences, orders and separate saved tastes survive deletion. These routes use the authenticated user ID. A conversation UUID alone grants no access.

Migration 0009 adds private Drizzle tables for conversations and messages. The server saves the latest user text and successful Genie reply together under the thread lock. It excludes tool payloads and masks UUIDs and common credential formats. The UI refreshes the list on focus and signals other tabs without sending message content. Existing browser-only chats are not imported. Run `node --import tsx scripts/check-chat-history.ts` to check isolation and lifecycle in a rolled-back transaction against the configured project.
