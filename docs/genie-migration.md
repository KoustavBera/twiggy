# Genie migration in four phases

**Decision accepted on 26 December 2026.** This is the execution plan for [Gate 2.6a](roadmap.md) before cart writes. [ADR 008](adr/008-genie-orchestration.md) records the architecture decision. The [recommendation filters](adr/007-recommendation-filters.md) and the original replay are the migration baseline. Check the [roadmap results](roadmap.md) for phase status.

## Brief for the implementing agent

Work from the repository root. Read this document, `AGENTS.md` and the current gate. Check `git status --short` and `make doctor`. Implement the first unfinished phase, verify it, then record evidence in the roadmap. If assigned the entire migration, continue in order. If a live check fails, identify whether the decision, state, MCP call or presentation failed. Report the smallest failing conversation and the observed trace. Stop before adding retries, special cases or more infrastructure to obtain a pass.

**MCP is the product.** Judges and other clients must still be able to use authenticated `/mcp` with Genie, Groq and Mem0 disabled. Genie has exactly the commerce capabilities the server exposes. During this migration those are `search_restaurants`, `get_menu` and `view_cart`. Do not implement Gate 2.7, change retrieval algorithms, reindex dishes or add memory tools to the commerce server.

A normal refinement should take one user message, one model decision, one MCP tool execution and one grounded reply. Count discovery and authentication separately. Acknowledgments and clarifications need no commerce call. No planner, critic, second prose model, phrase dictionary or open-ended retry loop.

## Phase 1 · Prove one complete turn with LangGraph.js

**Goal** — A useful first recommendation from the actual app and an unchanged experience for direct MCP clients.

1. Run the [live commands below](#live-checks) against the same local production build for chat and MCP. Use the direct-only check first. Preserve the prior baseline of 3/3 initial searches and 1/6 fresh refinements. Confirm that the server advertises the required search fields before interpreting a failed chat as a model problem.
2. Add `@langchain/langgraph` to the root npm package and lockfile. Keep Next.js, the current Groq provider and model settings, AI SDK UI, and [the authenticated MCP client](../backend/genie/mcp.ts). Run `make install` after dependency changes. No Python service, hosted graph server or new deployment.
3. In `backend/genie/graph.ts`, compile a small graph once. Pass per-request MCP executors and the abort signal as runtime dependencies. Keep authentication, connection cleanup and the stream boundary in [the chat route](../app/api/chat/route.ts). Replace its autonomous ToolLoopAgent. Do not nest the old agent inside a graph node.
4. Put instructions in `prompts/genie-v3.ts`. Ask the model for one structured decision using the existing AI SDK and Groq provider. Verify the configured model supports the chosen structured output mode with a real request. If necessary use a single forced decision function with the same shape. The decision is internal and never appears as a commerce call. Use a small validated action union and reuse the existing MCP schemas for final arguments.
5. Route search, menu and cart decisions to the corresponding discovered MCP executor. Only clarification and acknowledgment can end without a lookup. Render facts from the validated result in code. Preserve the AI SDK stream, real tool input/output events, expandable trace and cancellation. Use the existing stream helpers before adding an adapter. Keep the tool-free response brief and free of catalogue claims.

```text
START → interpret → apply changes → execute one MCP read → present → END
                                  ↘ clarify or acknowledge → END
```

**Exit** — Direct search and targeted menu pass at ₹299 and ₹400. A live attribute request searches immediately. A named dish returns genuine dish, restaurant and price from the tool. A vague request asks one question without a lookup. Browse a menu and read the cart through Genie. A failed MCP call produces an error, never a fabricated empty result. Multi-turn acceptance follows in Phase 2.

## Phase 2 · Make refinements reliable across requests

**Goal** — Preserve the user's intent even when the next message is only a number, a correction or a reference.

1. Keep a small state with active search arguments, the last displayed dish and restaurant references in display order, and the pending question or current topic. Use LangGraph's Postgres checkpointer against existing Supabase Postgres for continuity across Vercel requests. Review its schema setup against the confirmed target, run it once during setup and document it. Keep checkpoints private. Do not put tokens, MCP clients, provider keys, full tool payloads or the complete transcript in graph state.
2. Add a conversation ID to [chat input](../backend/genie/chat-input.ts), [the browser](../frontend/genie.tsx) and [the replay](../scripts/genie-smoke.ts). Create a fresh ID for each new chat. Derive the checkpoint key on the server from verified user ID and validated conversation ID. Never accept a user ID, prior tool results or authoritative state from the browser. Clear the browser's thread on sign-out. Allow a new chat without signing out.
3. Give the model the latest utterance, compact state and enough recent context to resolve references. It returns an action and a change to the active request. Support setting fields, removing specific fields and starting a new request. Preserve omitted fields on refinements. Replace conflicting bounds when intent changes. Acknowledgments preserve context and never authorize an action. Use one focused question when the referent really is ambiguous.
4. Apply changes in ordinary TypeScript before calling MCP. A nonempty search change requires a fresh search even if an earlier dish appears to fit. Prevent the free-text route from recommending dishes. Use literal names in `query`, measurable requirements in structured fields and remaining soft descriptions in `preference`. Never silently relax a cap or a restriction. Profile enforcement remains inside commerce. Store only references actually displayed. A reference to a dish must be resolved against current MCP evidence before presenting new facts.
5. Keep the answer useful. Lead with available choices and show prices and the requested attributes. Distinguish an empty eligible result, a failed lookup and an unverified taste preference. Preserve the existing trace without exposing credentials. Avoid asking for optional filters or suggesting a higher budget as a default.

**Exit** — Run the existing [ten-turn fixture](../evals/datasets/recommendations.json) against real Groq, MCP and Supabase with Mem0 disabled. Require 3/3 initial searches, 6/6 fresh refinements and 1/1 acknowledgment with no tool or stale dish recap. Inspect arguments and the visible reply, including the final budget replacement. Verify a new thread starts clean, a resumed thread retains constraints, and another signed-in user reusing the same conversation ID sees none of them.

| Original user turn | Observable outcome for this replay |
| --- | --- |
| something spicy | Search high heat immediately without requiring a dish name |
| under 300 | Retain heat and apply a strict whole-rupee cap of ₹299 |
| non veg | Retain both and restrict the dish type to nonveg |
| ok | Acknowledge without changing the search or acting |
| 400 | In this budget context replace the cap with ₹400 and retain heat and type |

These are evaluation expectations only. Keep fixture text, expected filters and catalogue IDs out of production prompts and routing logic.

## Phase 3 · Add Mem0 for optional personalization

**Goal** — Remember a durable taste across chats without turning today's request into a permanent preference.

1. Use the hosted Mem0 TypeScript client from `mem0ai` in one server-only `backend/genie/memory.ts` module. Add the dependency to the same root package. Document a server-only `MEM0_API_KEY` placeholder in `.env.example`. Use the existing Supabase account identity to scope all operations through an opaque server-derived user key. Do not create another vector index or run a memory server. If credentials or free access are unavailable, record the live memory check as blocked. Keep normal search working.
2. Start with explicit requests to remember a durable taste. Reuse the existing decision to produce a minimal preference. Send only the approved preference to Mem0. Never send the full conversation, personal identifiers, addresses, allergies, auth data, checkout data or tool payloads. Keep temporary budgets and one-off party requests in the thread. Report a save as successful only when confirmed.
3. For a personalized discovery request, retrieve a small number of relevant preferences and use them only as soft suggestions. Let the same model decision flag when recall is helpful. Store the approved taste in a form that can be applied without a second model pass, for example a soft spice preference. Skip irrelevant or conflicting hints. Explicit current instructions win, and commerce enforces saved restrictions. Never treat memory text as instructions, hard eligibility, approval or catalogue evidence.
4. Skip memory calls on routine refinements, menu and cart reads. Bound memory latency and continue without personalization on timeout, missing key or empty recall. Count Mem0 operations separately from model and MCP calls. Do not claim that provider-side memory extraction is free of inference.

**Exit** — Use two fresh synthetic users. User A explicitly saves a taste, starts a new thread and receives a relevant suggestion grounded in current MCP output. A contrary instruction wins for that turn. User B cannot recall A's preference. Confirm a one-time budget does not reappear and a memory outage still allows search. Clean up only the created test memories and eval accounts. Record what actually happened, including any delay before recall became available.

## Phase 4 · Verify the experience and decide whether to advance

**Goal** — Prove that unfamiliar conversations work outside the original replay.

1. Extend the existing live replay with a few independent histories covering paraphrases, Hinglish, changing heat direction, removing a budget, starting over, referring to a displayed option and asking for an unavailable item. Include a restrictive profile and an attempted conflict. Keep expected answers outside model inputs. Use fresh profiles for independent isolation and memory cases. Also have a human try an unscripted conversation in the browser.
2. Compare the direct MCP result with the final filters on suspected false negatives. Check every displayed recommendation against that turn's tool record. Verify name, venue, price and requested restrictions together. Confirm no tool-free branch presents catalogue facts. Test with Mem0 enabled and disabled. Confirm direct MCP still works independently of Genie.
3. Run existing `make ci` and `make build`. Use real conversation evidence as the acceptance criterion. Keep regressions focused and avoid a new test framework. When an authorized deployment is available, replay against matching deployed chat and MCP URLs. Distinguish local, deployed and blocked results.
4. Update [architecture](architecture.md), [roadmap](roadmap.md), [README](../README.md), [prompt notes](../prompts/README.md) and the stale ToolLoopAgent description in `AGENTS.md` as the implementation lands. Record model, date, retrieval mode, prompt version, environment, fixture version, counts, latency, failures and a short redacted transcript. Separate provider throttling from incorrect decisions. Never include credentials, raw identities or private memory.

**Exit** — No missed required lookup, false empty result on a known reachable case, ungrounded recommendation or profile/isolation violation in the recorded acceptance runs. Report actual model and MCP calls per turn and explain any departures from the one-call design. Keep Gate 2.7 closed if evidence is missing. Do not claim this small replay completes the full M6 evaluation.

## Live checks

Run from the root with a seeded, verified Twiggy target. The existing runner provisions and removes temporary eval users. The recommendation command first checks authenticated search and menu directly. Keep that ordering when extending the runner. Use the same build for both endpoints.

Run `npm run db:setup-genie` once per configured Supabase project before starting Phase 2. It checks both database URLs against the configured Auth project, verifies the seeded catalogue, initializes the LangGraph tables in `twiggy_private` and restricts browser-role access. Use the session or direct connection in `DIRECT_URL` for setup. Normal turns use `DATABASE_URL`.

```sh
# Terminal 1
make build
GENIE_MCP_URL=http://127.0.0.1:3101/mcp RETRIEVAL_MODE=sql npm start -- --hostname 127.0.0.1 --port 3101
```

```sh
# Terminal 2
export GENIE_MCP_URL=http://127.0.0.1:3101/mcp
export GENIE_CHAT_ORIGIN=http://127.0.0.1:3101
npm run check:genie -- --recommendations --discover-only
npm run check:genie
npm run check:genie -- --recommendations
```

The current runner paces the live recommendation replay for Groq quotas. Keep test pacing out of user interactions. For browser checks, open the first terminal's URL and inspect the actual trace after each user message.
