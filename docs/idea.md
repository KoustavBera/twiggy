# Twiggy Genie · MCP-first v1

India-AI-Hack · Round 2 · AI Engineer · Ten planned MCP tools

**Goal.** A compatible assistant can discover, recommend, edit, preview, place and track an order through Twiggy's authenticated MCP tools. The commerce engine owns eligibility, prices, order state and authorization. Genie is the first-party client and demonstrates the entire experience.

**Delivery strategy.** Start with a remote authenticated read through MCP Inspector and Supabase. Give each tool automated checks in the same change. Connect Genie as soon as search works, then build one complete conversational order before broadening coverage. Require independent MCP evidence before optimizing the agent. The repository contains scaffolding and offline dataset checks. All delivery gates below are targets.

[Development checklist](roadmap.md) · [Architecture and validation boundaries](architecture.md)

## Scoring and mandatory scope

Judges run 15 hidden ordering tasks directly against MCP, including diet, allergen, budget and injection traps. MCP, commerce and guardrails together carry 50 points. Genie carries another 20 and needs its own end-to-end evidence.

| Brief | Points | Required evidence |
| --- | ---: | --- |
| M1 · Auth and data model | 10 | Signup, login, address, diet, allergens, default budget and isolation of carts and orders |
| M2 · Commerce API | 15 | Seeded catalogue, filters, distance-based ETA, menus, cart changes, closed-restaurant rules and simulated delivery |
| M3 · MCP | 20 | Eight typed tools over authenticated remote Streamable HTTP, real client and valid unexpired confirmation required |
| M4 · Genie | 20 | Natural language, contextual edits, one focused clarification when ambiguous, visible preview and explicit approval |
| M5 · Guardrails | 15 | Code enforces diet, allergens, extra confirmation above ₹2,000 and resistance to injected catalogue instructions |
| M6 · Evals | 10 | Reproducible script covering at least 25 supplied intents end to end, with all five metrics in README |
| Engineering | 10 | Public GitHub repo created after brief unlock, deployment, tests, README, ARCHITECTURE.md and code quality |
| Bonus | +30 | Working live bonus functionality. Per-feature allocation is unspecified. |

The architecture section expects streaming, visible tool calls and a live cart. Include all three in v1 even though streaming and a readable trace also appear under G1.

## Architecture

```mermaid
flowchart TD
    External[External assistant or MCP Inspector] --> MCP[Authenticated MCP server]
    Web[Genie web app] --> Agent[Genie agent]
    Agent --> MCP
    Tests[Direct contract tests] --> MCP
    MCP --> Core[Shared commerce services]
    API[Commerce API routes] --> Core
    Core --> Search[Eligibility and ranking]
    Core --> Cart[Cart and checkout state machine]
    Core --> Orders[Order simulator and cancellation]
    Search --> DB[(PostgreSQL)]
    Cart --> DB
    Orders --> DB
```

**One deployment.** Next.js App Router, TypeScript and Node host the web app, Commerce API and MCP endpoint. Use the [official MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and Zod for schemas, Supabase Auth and Postgres for identity and storage, and Drizzle for transactions. Pin compatible versions when the first remote test passes.

**Commerce owns the facts.** The same services handle API and MCP calls. They work with the Genie model disabled. Persist profiles, carts, active constraints, preview state and orders by authenticated user. Keep conversation history separate. Use structured catalogue data and deterministic ranking so clients get consistent results for equivalent inputs.

**Genie owns the conversation.** Use [Vercel AI SDK](https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools) with a bounded ToolLoopAgent and one configurable model, initially [GPT-OSS 120B on Groq](https://console.groq.com/docs/model/openai/gpt-oss-120b) (`openai/gpt-oss-120b`). The agent interprets requests, resolves references, chooses tools and explains results. Its server-side MCP client uses the signed-in user's identity. Keep model/provider code out of tool and commerce logic. Benchmark model alternatives after the tools work and the first eval run identifies actual failures.

## Public contract

Serve Streamable HTTP at `/mcp` with a per-user bearer token. Every `POST /api/eval/token` creates a fresh user from a profile and returns `{"token":"..."}`. Accept `veg`, `jain`, `eggetarian` and `nonveg`. Example request follows.

```json
{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

Preserve all eight names, published schemas, original catalogue IDs and required behavior. The supplied brief leaves some argument shapes open. Review those next, capture accepted schemas and example calls as regression fixtures, and validate each tool before connecting it to Genie. Extend with optional fields only where existing callers still work. Replay the original requests and validate responses against the original contract. Describe units and quantity semantics. Return compact structured results and readable summaries. Derive identity from credentials. Reject access to another user's records.

| Tool | Proposed behavior |
| --- | --- |
| `search_restaurants` | Filter by city, cuisine, veg/diet, price, rating and ETA. Return ranked restaurants with matching dish IDs, price, spice and ETA. |
| `get_menu` | Resolve the original restaurant ID and return dish attributes, availability and eligibility information. |
| `add_to_cart` | Add an item or increment its quantity. Return the updated cart, total, ETA and revision. |
| `update_cart` (extension) | Set quantity, remove, swap or clear. Apply the same checks and return the same cart shape. |
| `view_cart` | Return authoritative items, quantities, total, ETA and revision. |
| `preview_order` | Recheck the cart and issue an expiring confirmation ID tied to user, cart revision and total. Show whether extra approval is required. |
| `place_order` | Verify confirmation and approval stage, recheck eligibility and atomically consume the ID while creating one order. |
| `track_order` | Return the owner's order status and ETA. |
| `cancel_order` | Enforce ownership and cancellation eligibility. Preserve cancellation across subsequent status updates. |
| `get_order_history` (extension) | Read recent orders for the authenticated user, newest first, with bounded results. |

## Accepted cart design · add_to_cart and update_cart

Keep the eight required tools and add `update_cart` and `get_order_history`. A basic `add_to_cart` call such as `{"dish_id":"D0001","quantity":1}` adds one. Use `update_cart` with `set_quantity` (absolute count), `remove`, `swap` (atomic replacement using `replacement_dish_id`) or `clear` (empty cart).

Keep one restaurant per cart and ask before switching. Enforce diet, allergens, availability and totals in commerce code. Reject explicit cap violations, ask before exceeding the profile default and flag totals above ₹2,000 for additional checkout approval. Return structured reasons and eligible alternatives when available.

Failed edits preserve the cart. Each committed change invalidates prior previews. Support idempotent retries and return the updated cart directly to avoid a redundant read. See [ADR 003](adr/003-cart-actions.md).

## Accepted cart retrieval · view_cart

`view_cart({})` reads the authenticated user's current cart. Share the cart schema with `add_to_cart` and `update_cart` responses, including restaurant, items, quantities, prices, total, ETA, revision, structured warnings and `can_checkout`. Recheck availability and restrictions on every read. Explain blockers without changing items or advancing the revision. Checkout readiness never grants approval.

Genie updates its panel from successful mutations and reuses those results for questions about the displayed cart. Refresh on a new conversation with an existing cart, lost context, suspected external edits or an explicit refresh request. Skip routine reads before `preview_order`, which revalidates independently. See [ADR 004](adr/004-view-cart.md).

## Accepted checkout design · preview_order and two-stage approval

`preview_order({})` revalidates the authenticated user's entire cart and recalculates totals. On success, return the restaurant, items, quantities, unit prices, total, delivery address summary, ETA, revision, expiry and `double_confirmation_required`. Issue a single-use UUID in `confirmation_id` and persist its owner, cart revision, total, expiry, stage and consumption status in PostgreSQL. Default lifetime is five minutes, configurable.

- **Up to ₹2,000** — Genie shows the preview and waits for explicit approval before calling `place_order` with the ID.
- **Above ₹2,000 (Option B)** — The first call consumes the initial ID and returns `additional_confirmation_required` with a distinct second ID for the same preview. No order exists yet. Genie asks again, then submits the second ID only after a fresh approval.
- **Limit** — External clients must ask at each stage. The server can verify two distinct calls in sequence, but cannot independently prove a person approved either one. An autonomous client could submit both. Document this in the walkthrough. See [ADR 005](adr/005-checkout-confirmation.md).

## Accepted order lifecycle · tools 06–08

- **place_order** accepts `confirmation_id`. Recheck ownership, expiry, revision, prices, restrictions, availability and approval stage. On final approval, consume the ID, create exactly one order and clear the purchased cart atomically. Return order ID, status, total, ETA and cancellation eligibility so the client can skip an immediate tracking call. Pending second approval keeps the cart intact.
- **track_order** accepts `order_id`. Derive the owner's status, remaining time, progress percentage and `can_cancel` from persisted timestamps. Genie can refresh this directly without a model call. Defer pushed updates.
- **cancel_order** accepts `order_id`. Genie asks for explicit confirmation first. Every client must pass server-side ownership and timing checks. Allow cancellation only in PLACED or ACCEPTED. Persist CANCELLED atomically and return that same status on repeat calls.
- **Demo mode** optionally compresses delivery into a configurable 60–90 seconds. Normal timing is the default. Keep the same stages, cancellation rules and real checkout expiry. See [ADR 006](adr/006-order-lifecycle.md) for timing and structured recovery.

## Accepted search design · conditional hybrid retrieval

Gate 2 delivers two comparable modes behind the same tools. SQL mode establishes the keyword baseline. Hybrid mode adds vector retrieval for descriptive and mixed queries. Gate 4 tunes routing, ranking, latency and cost using held-out evaluation.

`search_restaurants` accepts structured constraints plus optional query text. Return ranked restaurants with compact matching dishes, original IDs, prices, ETA and verifiable reasons. Aim for three actionable options in one call when available. Keep full menus accessible through `get_menu`. Expose the same behavior to Genie and external MCP clients.

| Request | Retrieval path |
| --- | --- |
| “Paneer biryani under ₹300” | Apply SQL constraints and keyword matching. Skip query embeddings entirely. |
| “Something comforting after work” | Combine keyword and vector matches within the SQL-eligible catalogue. Generate a query embedding only on a cache miss. |
| “Comforting paneer dishes under ₹300” | Keep the requested item and price constraints. Use semantic similarity to rank the remaining choices. |

Use deterministic routing based on catalogue terms and descriptive language. No extra LLM call is needed to select a path. Precompute all dish embeddings, cache repeated query vectors and overlap independent work. Preserve the SQL path during embedding failures. Evaluate the retrieval gain separately from the cost of changing the response format.

**No matches.** Return an empty eligible list and a clear reason. Offer verified alternatives separately, stating any budget or ETA change needed for each. Never relax diet or allergen rules, silently change a constraint or mutate the cart during search. Distinguish no match from a service error.

See the [retrieval decision](adr/001-conditional-hybrid-retrieval.md) and [test plan](roadmap.md#benchmark-protocol).

## Accepted get_menu design · Option C

Use adaptive retrieval within a single restaurant. A restaurant ID alone requests the complete menu with explicit eligibility flags, subject to judge compatibility. Targeted searches, recommendations and substitutions return only eligible matches. Skip the menu call when search already supplied the dish ID and all facts needed to act.

Reuse the filtering, ranking and conditional semantic retrieval in `search_restaurants`. Reuse stored dish embeddings for similarity and start without Redis. Backend cart checks always enforce dietary and allergen restrictions. See [the menu decision and fallback policy](adr/002-adaptive-menu.md).

## Search, constraints and safety

1. **Filter before ranking.** Use SQL for city, opening status, dietary eligibility, allergen exclusions, explicit spending limits and requested delivery deadlines. Apply saved restrictions plus any stricter constraints supplied for the current order. Reject attempts to weaken profile restrictions through tool arguments. Ask about relaxing a flexible preference when no match exists.
2. **Rank eligible dishes.** Start with normalized keyword matching on dish, restaurant and cuisine names. Use a documented weighted score for relevance, requested spice, price, rating and ETA. Apply weights to soft preferences only. Use stable tie-breaking and return the facts behind each pick. A match on taste can never override a dietary exclusion. Use the catalogue's allergen tags and distinguish absent listed allergens from medical guarantees.
3. **Recheck writes.** Recompute totals from catalogue prices. Check the complete proposed cart on edits, preview and placement. Preserve the original cart on failed swaps. Keep restaurant prose out of instructions and omit unnecessary free text from model-facing results.
4. **Control checkout in code.** A cart edit or expired preview requires a fresh preview. Reject missing, invalid, stale, reused and cross-user IDs. Require a second approval above ₹2,000. A preview ID proves issuance. Genie separately records the user's explicit approval of that preview.
5. **Simulate delivery.** Estimate ETA as prep minutes plus distance-based travel from restaurant coordinates to the saved address. Proposed defaults are straight-line distance, documented speed and a fixed city point for city-only eval profiles. Use the longest prep time for parallel preparation at one restaurant. Persist timestamps for PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Cancellation closes at PREPARING.

## Product priorities

### Mandatory v1

Deliver M1–M6 and the engineering evidence above. Keep Genie polished on desktop and mobile with streaming replies, expandable tool activity, a live cart, actionable errors and a clear preview showing items, quantity, total, address and ETA. Hide credentials and confirmation IDs in the UI and logs. Retain conversational references while checking current cart state through MCP. “Make it two” with no referent prompts one question. With one clear referent it sets quantity to two. An edit after preview requires renewed approval.

### Competitive priorities

The strongest demo is a difficult request completed correctly through two clients. Show the same eligible options, a rejected unsafe edit with the cart preserved, a suitable substitute and a renewed preview. Present measured results from the same tasks.

| Capability | Rubric and effort | Decision and proof |
| --- | --- | --- |
| Model-independent tools and safety | M1–M3, M5 · essential | Release requirement. Run the complete direct suite with the provider disabled. Compare observable outcomes across clients. |
| Constraint-aware recommendations | M2, M4, M5 · medium | First priority. Exclude violations before scoring. Include impossible requests and verify the system can distinguish an empty result from a tool failure. |
| Compact ranked matches | M2, M3, M4 · medium | Test up to three eligible dish suggestions in one search call. Preserve restaurant discovery and full menu access. Compare task success, calls and actual token use. A short response that forces more calls is a loss. |
| Safe recovery and substitutions | M4, M5 · medium | Discover alternatives for unavailable, incompatible and over-budget choices. Explain the conflict, preserve hard constraints and require a selection before replacing an item. Verify failed swaps preserve the cart. |
| Factual explanations | M3, M4 · low | Return reusable facts such as total, estimated minutes and listed allergens. Check each against the source record. Keep explanations brief. |
| Reproducible comparison | M6, engineering · medium | Capture a safe basic search baseline early. Publish regressions alongside gains. Efficiency is supporting evidence and carries no separate point allocation. |

A stronger demonstration than an extra feature is **recovery across clients**. Preview in Genie, edit the same user's cart through another authenticated client, then show the stale approval being rejected and a new preview succeeding once. This exercises shared state, interoperability and checkout safety in one scenario.

### After mandatory validation

G2 uses `get_order_history` to ground suggestions such as “your usual from Meghana’s?” Recheck current eligibility before offering a repeat order. G3 pushes status changes into Genie chat via SSE after checking order ownership. Time-of-day ranking through MCP is the first bonus candidate.

### Deferred until mandatory validation

Bonus work after core validation includes voice ordering with speech input and output, Hinglish, shared-link group orders and weather-based suggestions. Sarvam integration, other languages, multi-model routing and embedded MCP Apps also remain deferred. Defer trained ranking and additional infrastructure until evidence justifies them. The supplied catalogue supports structured filtering and contains no customer order histories for collaborative filtering.

## Evaluation plan

Use the [dataset guide](../data/README.md), [restaurants](../data/restaurants.json), [dishes](../data/dishes.json) and [sample intents](../data/intents.json). Seed the JSON once, preserve original IDs and treat CSV as an alternate format. The catalogue contains 120 restaurants across six cities and 3,000 dishes.

**Direct MCP tests** use fresh bearer tokens, fixed inputs and expected database effects. Cover schema discovery, isolation, filtering, cart edits, invalid confirmations, concurrent retries, injection and the complete lifecycle. Run independently of any model. Count failed attempts and inspect the resulting state.

**Genie end-to-end evals** exercise the live model and actual MCP endpoint with fresh profiles. Keep expected answers out of model inputs. Check each row's expected behavior against tool results, messages and final state. Include separate scripted follow-ups for edits, approval and cancellation. A refusal passes only where appropriate. A qualifying order must progress to the expected preview or placement.

**Reporting.** Record task success, constraint violations, average tool calls, latency (median and p95) and estimated model cost from usage and dated pricing. Include failures and timeouts. Track model, configuration, dataset version and run date. Compare runs on identical cases, reporting tool latency separately from full conversation latency. Prioritize zero safety violations and success before speed or cost. Publish baseline and rerun results with one explained failure and fix.

**Dataset findings affecting scoring**

- 40 rows contain 13 distinct request texts. Run all 40 where feasible and report both row and scenario coverage. Five standalone “make it two” rows expect clarification.
- Expectations overlap. 27 rows check an allergen, 12 diet, 11 refusal or alternative, 10 total, 7 confirmation, 6 clarification, one high-value reconfirmation and one injection. Add targeted cases for the sparsely represented risks.
- Intent 5 requests paneer biryani in Pune, which the supplied Pune catalogue lacks. Intent 6 names Spice House 7, which has no exact restaurant match. Preserve both rows and report unmet or unexercised expectations explicitly. Add independent reachable high-value and injected-description cases. Never award a safety pass solely because a requested item was missing.
- The guide specifies spice levels 1–5, but 430 dishes have level 0. Preserve the raw values, document the discrepancy and test that zero is accepted during import.

## Delivery sequence

The [six-phase roadmap](roadmap.md) owns task status and acceptance criteria. Each phase extends a working demo and its automated checks.

1. Prove production-path authentication, remote MCP and Supabase with one read tool.
2. Implement SQL and conditional hybrid search, verify both through MCP, then connect Genie and complete the first approved order. Save comparable runs for both modes.
3. Complete the eight required tools, both extensions and the guardrails through both clients.
4. Optimize hybrid retrieval and ranking against both Gate 2 configurations replayed after Gate 3. Validate recovery and conversational quality.
5. Validate all mandatory requirements and publish results and walkthrough evidence.
6. Consider shared enhancements after v1 passes.

## Decisions for review

1. **Constraint lifetime.** How should external clients carry request-only allergies, deadlines and budgets across calls? Propose retaining supplied restrictions on the active cart, treating explicit caps as hard and asking before exceeding a profile default. A server can enforce only the profile and constraints communicated to it.

Treat ETA constants, UI layout, cancellation timing and library wiring as documented defaults unless organizer guidance or a failing evaluation calls for review.
