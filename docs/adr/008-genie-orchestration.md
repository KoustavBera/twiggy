# 008 · LangGraph.js and Mem0 in the Genie client

**Accepted for implementation, 26 December 2026.** Follow the [four-phase migration plan](../genie-migration.md). The current ToolLoopAgent remains in place until Phase 1.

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

## Boundaries

Do not expose Genie memory or checkpoint state through commerce tools. Never checkpoint request credentials. Preserve [ADR 007](007-recommendation-filters.md) contracts and the existing consent rules. The lifetime of cart constraints across different MCP clients remains a separate Gate 3 decision.
