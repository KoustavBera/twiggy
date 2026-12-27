# Twiggy Genie Architecture

The single authoritative architecture document lives at the repository root in [ARCHITECTURE.md](../ARCHITECTURE.md) (required by the hackathon brief and maintained as one source of truth to prevent drift).

![Twiggy v1 architecture](twiggy-v1.svg)

## Quick links

- [Component ownership & state boundaries](../ARCHITECTURE.md#1-component-ownership--state-boundaries)
- [Authentication, session handling & user isolation](../ARCHITECTURE.md#2-authentication-session-handling--user-isolation)
- [Shared SQL eligibility, totals, ETA & prompt-injection defense](../ARCHITECTURE.md#3-shared-sql-eligibility-totals-eta--prompt-injection-defense)
- [Conditional hybrid retrieval, fallback & adaptive menus](../ARCHITECTURE.md#4-conditional-hybrid-retrieval-fallback--adaptive-menus)
- [Cart revisions, transactional confirmations & second approval](../ARCHITECTURE.md#5-cart-revisions-transactional-confirmations--second-approval)
- [Delivery simulation, tracking & cancellation](../ARCHITECTURE.md#6-delivery-simulation-tracking--cancellation)
- [Genie orchestration, memory & UI caching](../ARCHITECTURE.md#7-genie-orchestration-memory--ui-caching)
- [MCP tool surface (8 required + 2 extensions)](../ARCHITECTURE.md#8-mcp-tool-surface-8-required--2-extensions)

## Architecture Decision Records

- [ADR 001 · Conditional hybrid retrieval](adr/001-conditional-hybrid-retrieval.md)
- [ADR 002 · Adaptive menu retrieval](adr/002-adaptive-menu.md)
- [ADR 003 · Dedicated cart updates](adr/003-cart-actions.md)
- [ADR 004 · Read-only cart synchronization](adr/004-view-cart.md)
- [ADR 005 · Checkout confirmation](adr/005-checkout-confirmation.md)
- [ADR 006 · Placement, tracking and cancellation](adr/006-order-lifecycle.md)
- [ADR 007 · Recommendation filters](adr/007-recommendation-filters.md)
- [ADR 008 · LangGraph.js and Mem0 in Genie](adr/008-genie-orchestration.md)
