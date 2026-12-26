# Backend · Shared Commerce Core & MCP Server

Houses the single source of truth shared by both Commerce API routes and the authenticated `/mcp` Streamable HTTP endpoint (wired into the single Next.js App Router deployment — see [../docs/architecture.md](../docs/architecture.md)).

Planned structure (Gates 1–3):
- `db/` — Drizzle schema, migrations, and catalogue seed script (`R001`–`R120`, `D0001`–`D3000`)
- `domain/` — Eligibility filtering, deterministic ranking, cart & checkout state machine, ETA & order simulator
- `mcp/` — `@modelcontextprotocol/sdk` server registering the eight required tools and two extensions with Zod schemas
- `api/` — Shared handlers for auth, profiles, `POST /api/eval/token`, and commerce routes

Rules: Keep all model/provider SDK code **out** of `backend/`. Everything here must work with Genie disabled.
