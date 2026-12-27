# 008 · LangGraph.js and Mem0 in the Genie client

**Accepted for implementation, 26 December 2026.** Follow the [four-phase migration plan](../genie-migration.md) and see the [roadmap](../roadmap.md) for live results.

## Why

The live replay recorded in [Gate 2.6a](../roadmap.md) passed all three initial searches but only one of six refinements performed a fresh search. An agent step limit cannot force a tool call when the model replies directly. Reconstructing constraints from prior prose also lets earlier recommendations substitute for current evidence.

## Decision

Keep one Next.js deployment. Use [LangGraph.js](https://docs.langchain.com/oss/javascript/langgraph/graph-api) inside Genie's chat route for explicit transitions. Keep the current configurable model, AI SDK UI and authenticated HTTP MCP client. The model interprets the request once. Code merges changes, executes the required read and presents verified results. Direct MCP clients have no graph or memory dependency.

| Data | Owner | Lifetime |
| --- | --- | --- |
| Active search and displayed references | Genie via a [thread checkpointer](https://docs.langchain.com/oss/javascript/langgraph/checkpointers) on existing Postgres | One user's conversation |
| Explicitly remembered soft tastes | Genie via [Mem0](https://docs.mem0.ai/) | Across that user's conversations |
| Eligibility, profile restrictions, catalogue, carts and orders | Existing commerce services and Supabase | Authoritative domain records |

A graph makes the execution path observable. The model can still misunderstand an utterance, so live conversations decide acceptance. A small TypeScript controller would also work. LangGraph was chosen for explicit branching, thread continuity and team familiarity. Mem0 adds a network dependency for personalization only. It must be possible to turn it off without losing conversation continuity.

Phase 2 uses LangGraph's Postgres saver in the existing `twiggy_private` schema. The authenticated user and validated conversation UUID scope the checkpoint key. One turn holds a transaction-scoped advisory lock for that key through the checkpoint write. Only compact thread state uses a tracked channel. Decisions, tool payloads and presentation text are transient. Run `npm run db:setup-genie` on the verified project during setup.

Phase 3 uses hosted Mem0 via server-only `backend/genie/memory.ts` (`mem0ai`) scoped by an opaque SHA-256 `tgm_*` key derived from the authenticated Supabase user ID. Only explicit durable soft tastes (`preferred_spice`, `preference`) are saved with `infer: false` and structured metadata; hard constraints, budgets, and personal data stay out of Mem0. Memory traces stream via `data-memory` and are never checkpointed. Missing keys or timeouts degrade cleanly without blocking search.

## Boundaries

Do not expose Genie memory or checkpoint state through commerce tools. Never checkpoint request credentials. Preserve [ADR 007](007-recommendation-filters.md) contracts and the existing consent rules. Gate 2.7 scopes explicit order restrictions to the active cart across clients. See [ADR 003](003-cart-actions.md).

## Update · Full conversational ordering & M6 telemetry (27 December 2026)

Genie now exposes all 10 MCP tools (`search_restaurants`, `get_menu`, `view_cart`, `add_to_cart`, `update_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, `get_order_history`) inside the compiled LangGraph.js graph (`backend/genie/mcp.ts`, `backend/genie/graph.ts`, `prompts/genie-v5.ts`):

- **Approval state machine in graph code:** `ThreadState` adds private checkpointed `pendingApproval` (`order_preview`, `cancel_order`, `restaurant_switch`, `budget_overrun`) and `lastOrderId`. Mutating calls (`place_order`, `cancel_order`, restaurant switches, budget overruns) require explicit `confirm_pending` on a subsequent turn; orders above ₹2,000 advance from `stage: 1` to `stage: 2` with the server-issued second confirmation ID without auto-placing.
- **Confirmation ID privacy:** `summarizeThreadForModel()` omits `confirmationId` and internal approval args from model prompts; reply text never renders confirmation IDs; `app/api/chat/route.ts` and `frontend/tool-activity.tsx` strip `confirmation_id` from streamed UI events and raw traces.
- **Multi-tool tracing & usage telemetry:** Each tool invocation emits paired `tool-input-available` / `tool-output-available` (or `tool-output-error`) events with its own `toolCallId`. `data-usage` streams `model`, `inputTokens`, `outputTokens`, `totalTokens`, `toolCalls`, and `toolLatencyMs` for `evals/runner.py --mode e2e`.
- **Verification status:** Verified offline in `tests/genie-ordering.test.ts` (full ordering flow, >₹2,000 double confirmation, confirmation-ID privacy, restaurant-switch approval) and `tests/test_e2e_eval.py`.
- **Live Vercel Production check (27 December 2026):** User verified the standard conversational ordering flow end-to-end on `https://twiggy-iota-nine.vercel.app`: veg dish search under ₹500 (3 distinct restaurants) → `"Add the second one"` with an existing ₹272 cart prompted explicit restaurant-switch approval → `"yes"` switched to `Peanut Chikki (Special)` (₹124) → `"peanut chikki"` updated cart to 2 servings (₹248) → `"Place my order"` previewed without leaking a confirmation ID → `"yes"` placed the order (`₹248`, 32 min) and cleared the cart → `"Track my order"` reported `placed` (0%, ~32 min) → `"Cancel it"` asked explicit confirmation → `"Yes"` cancelled the order (`Cancelled order · cancelled`).
- **Post-check polish (27 December 2026):** Added UUID-redacted MCP error forwarding (`readToolErrorText()` in `app/api/chat/route.ts` → `ToolActivityPill` `errorText`), tightened `prompts/genie-v5.ts` so `"make it two"` with `topic === "cart"` routes to `update_cart(set_quantity: 2)` (while standalone `"make it two"` still clarifies), and assigned dedicated icons for `place_order`, `track_order`, `cancel_order`, and `get_order_history`.
- **Post-polish live Vercel Production check (27 December 2026):** Verified `"Make it two"` right after `add_to_cart` resolved via `Viewed cart · ₹124` → `Updated cart · ₹248` with no extra clarifying question, and verified the full **>₹2,000 double-approval** flow (`17 × Peanut Chikki (Special)`, `₹2,108`): `Previewed order · ₹2108` (no confirmation ID leaked) → `"yes"` → `Second approval needed` → `"yes"` → `Placed order · ₹2108` (cart cleared).
- **MCP Inspector v2.20.0 live check (27 December 2026):** Verified all 10 tools and the full >₹2,000 two-stage exchange on `https://twiggy-iota-nine.vercel.app/mcp` (`10 × D2107 Rava Upma`, ₹2,720): Stage 1 returned `additional_confirmation_required` with a distinct second ID (`get_order_history` = 0), Stage 2 returned `PLACED`, and replaying the first ID returned `isError: true`. Paced `evals/runner.py --mode e2e` remains open.
- **Schema hardening (27 December 2026):** Split `catalogue_query` into `dish_query` + `restaurant_name` on `search_restaurants` (and `dish_query` on `get_menu` / `find_substitute`), renamed Genie's per-serving cap to `max_dish_price_inr` vs `add_to_cart.constraints.max_order_total_inr`, unified `find_substitute` onto the grounded `heat`/`preference` wrapper (closing the grounding bypass), made `get_menu` input nullable with top-level `restaurant_id`, removed unused `limit` from `search_restaurants` decisions, constrained `cuisine` to the 8 catalogue values, added non-empty `heat.bounds` and cross-field rules on `update_cart` and `save_preference`, enriched `ThreadState.displayed` / `activeRestaurant`, and added `recentOrders` with private 1-based `order_position` resolution for `track_order` / `cancel_order` without exposing raw order UUIDs. Updated `prompts/genie-v5.ts`.

## Follow-up · Rate limits and approval recovery

On 27 December 2026, Vercel logs for production commit `2821820` recorded two `POST /api/chat` failures at 22:19 IST. Groq returned HTTP 429 during interpretation, before any MCP tool ran. Genie now reports rate limits explicitly and logs error classes, HTTP status and allowlisted validation paths. It accepts omitted unused decision fields while keeping an explicit per-serving price decision and the existing validation rules. A failed interpretation or interruption before a write preserves pending approval for a later explicit reply in the same conversation.

Commit `d5c7a7f` uses Groq's `Retry-After` value on a 429 and falls back to 30 seconds when it is missing or invalid. The composer shows the countdown and blocks Send, Enter submission and Retry until it expires. The user chooses when to retry after the countdown. The app sends no automatic probe or replay.

### Local browser replay · 27 December 2026

The user ran Genie at `localhost:3000` with a Bengaluru city-only profile and a ₹500 default budget.

| Check | Observed result |
| --- | --- |
| Standalone “Make it two” | Genie asked which dish or option the user meant. |
| “Show me Mysore Masala Dosa from Chaat Hub 1” | Genie returned three matching variants at ₹343 each. |
| Add and approve a budget increase | The add prompted for approval. “Yes” updated the cart to three servings at ₹1,029. |
| Decline a checkout preview | “No cancel it” declined the ₹1,029 preview. The cart was available for the next edit. |
| “Make it 7” and approve | Genie asked for budget approval. “Yes” updated the cart to seven servings at ₹2,401. |
| Preview and place the ₹2,401 order | The first “yes” prompted for a second approval. The second “yes” placed the order with a 35-minute ETA. |
| Track and cancel | Tracking showed `PLACED` and cancellation available. Genie asked for confirmation, then cancelled the order after “yes.” The newest order on `/orders` showed **Cancelled** at ₹2,401. |

Offline tests covered Groq 429 metadata and the cooldown fallback. A separate regression against disposable PostgreSQL 16 verified that `PostgresSaver` retains the pending approval across connections and a failed decision. `make ci` and `make build` passed for the cooldown changes.

The production cooldown build showed its countdown on a 429 at 22:43 IST. The follow-up UI keeps Send inactive during that same retry window, preserves the draft and keeps the rate-limit message visible. Retry returns when sending is available again. Approval recovery after a live 429, the simplified production UI and the paced M6 evaluation remain open. See the [release checklist](../roadmap.md#gate-5--release-and-judging-evidence-m1m6-engineering).

The next revision adds a two-second pause after a successful chat turn. If a successful Groq response reports zero request or token quota, Send stays inactive through the reported reset for that counter. After a 429, Genie uses `Retry-After` first, then a known depleted quota reset. The fallback is five seconds when neither is available. The browser resumes manual sending after the wait. The verified dev configuration used `qwen/qwen3.8-27b`. The Vercel project had no `MODEL_NAME` override and used the application default `openai/gpt-oss-120b`. The logged 429 did not identify the exact quota bucket. For the next production smoke, set Vercel Production’s `MODEL_NAME` to `qwen/qwen3.8-27b` and redeploy so the smoke uses the same model as the local replay.
