# Frontend · Genie Web App

Next.js App Router (TypeScript) client and single-deployment host for Twiggy Genie (first ordering flow in Gate 2, refined through Gate 4 — see [../docs/architecture.md](../docs/architecture.md)).

Planned capabilities:
- Auth & user profile preferences (address, diet, allergens, default budget)
- Streaming Genie chat via Vercel AI SDK bounded `ToolLoopAgent` (configurable model, default `openai/gpt-oss-120b` on Groq)
- Expandable readable tool-activity trace
- Live cart view synced with authoritative MCP state
- Clear order preview & explicit approval UX (including extra approval step above ₹2,000)
- Secret/token and raw confirmation ID redaction in all UI renders
