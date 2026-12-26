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

## Ordering profiles

`GET /api/profile` and `PUT /api/profile` require a Supabase bearer token. GET returns `{"profile":null}` before a user saves preferences. PUT replaces the caller's complete profile with `city`, `diet`, `allergens`, `budget` in INR, and `address`. Supply an address as `{"label":"Delivery address","lat":12.97,"lng":77.59}` or use `null` for a city-only profile.

The commerce service reads the same private profile row for password login and eval identities. Eval token requests may omit the address and still return only `{"token":"..."}`. Existing profiles without an address read as city-only profiles. Gate 2.3 resolves their ETA using the documented city centroid.

## Search and recovery

1. Derive identity from credentials. Merge profile restrictions with stricter supplied constraints. Preserve relevant restrictions across edits.
2. Filter by eligibility in SQL. Match normalized keywords and rank eligible options with documented weights and deterministic tie-breaking. Requested limits are hard constraints. Preferences affect ordering.
3. Return enough structured facts to select a dish or explain a conflict. Distinguish no available match from an execution error. For substitutes, search within the same hard constraints and wait for selection before changing the cart.
4. In Gate 2, the shared commerce service supports `RETRIEVAL_MODE=sql` for the baseline and `RETRIEVAL_MODE=hybrid` for [conditional hybrid retrieval](adr/001-conditional-hybrid-retrieval.md). Both modes expose the same contracts. Exact and filter-only requests skip embeddings. Routing is deterministic and independent of Genie.
5. For descriptive and mixed queries in hybrid mode, overlap keyword search with query-vector lookup. Cache vectors by normalized query and model version. Reapply SQL eligibility for every caller before similarity ranking, preserve explicit item constraints, merge by dish ID and rerank. Report degraded SQL fallback when vector retrieval fails.
6. Verify both modes directly through MCP in Gate 2. In Gate 4, compare tuning changes with the SQL and untuned hybrid results using the [benchmark protocol](roadmap.md#benchmark-protocol). All candidates remain subject to the same eligibility rules.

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
