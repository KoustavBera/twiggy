<p align="center">
  <img src="genie-logo-3d-transparent.png" alt="Twiggy Genie" width="500" />
</p>

<p align="center">
  <strong>AI food discovery and ordering over an authenticated remote MCP server — built for India-AI-Hack by AccioJobs.</strong>
</p>

<p align="center">
  <a href="https://twiggy-iota-nine.vercel.app"><img src="https://img.shields.io/badge/Live%20App-Vercel-111111?style=flat-square&logo=vercel&logoColor=white" alt="Live App" /></a>
  <a href="https://twiggy-iota-nine.vercel.app/mcp"><img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-4F46E5?style=flat-square" alt="MCP Streamable HTTP" /></a>
  <img src="https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js 16" />
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9" />
  <img src="https://img.shields.io/badge/Node.js-22.x-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22" />
  <img src="https://img.shields.io/badge/Python-3.12-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.12" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="https://twiggy-iota-nine.vercel.app">Live App</a> ·
  <a href="#connect-to-mcp">MCP Endpoint</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/demo-guide.md">Demo Guide</a> ·
  <a href="docs/adr/">ADRs</a>
</p>

---

## Genie - Client

<p align="center">
  <img src="genie-demo-loop.gif" alt="Twiggy Genie end-to-end ordering demo" width="840" />
</p>

<p align="center">
  <sub>Live web app: <a href="https://twiggy-iota-nine.vercel.app">twiggy-iota-nine.vercel.app</a> &nbsp;|&nbsp; Remote MCP endpoint: <code>https://twiggy-iota-nine.vercel.app/mcp</code></sub>
</p>

---

## The Problem & Solution

AI food ordering fails when safety lives in prompts alone. Models invent prices, miss allergens, follow prompt injections in menu text, and place duplicate or unapproved orders.

Twiggy Genie enforces every rule in code behind one authenticated MCP server. External assistants and Genie's web app share ten PostgreSQL-backed tools with SQL-first filtering, transactional single-use checkout confirmations, and a mandatory second approval above ₹2,000.

---

## Key Features

- **Hard constraints enforced in SQL** — City, open status, four diets (`jain`, `veg`, `eggetarian`, `nonveg`), seven allergen tags, budget caps, and Haversine ETA filters run before any ranking or vector similarity scoring.
- **Monotonic safety guarantees** — Saved profile restrictions merge with stricter request filters; attempts to weaken a user's saved diet or allergens are rejected by the server.
- **Prompt-injection resistance** — Catalogue `description` text (including adversarial entries) is excluded from search matching, embeddings, and model-facing tool outputs.
- **Single-use transactional checkout** — `preview_order` binds an expiring confirmation UUID (300 s TTL) to `(user_id, cart_revision, total)`; `place_order` consumes it atomically inside a Drizzle transaction and requires a distinct second UUID strictly above ₹2,000.
- **Conditional hybrid search & adaptive menus** — Deterministic routing skips embeddings on filter-only and exact queries, runs SQL + `pgvector` cosine fusion on descriptive queries with automatic SQL fallback, and supports same-restaurant milder substitutions.
- **One contract for every client** — Remote Streamable HTTP `/mcp` exposes 8 required tools plus 2 extensions (`update_cart`, `get_order_history`) with strict Bearer-only auth, identical Commerce API parity, and complete user isolation.
- **First-party Genie web app** — Streaming LangGraph.js + Groq chat, expandable tool-call trace with UUID/secret redaction, live slide-over cart drawer, order history, and optional Mem0 soft-taste hints.
- **On-demand delivery lifecycle** — Five simulated stages (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`) with normal and accelerated demo modes, plus persistent cancellation strictly before `PREPARING`.

---

## How It Works

```mermaid
flowchart TD
    Ext["External MCP Client (Claude / Cursor / Inspector)"] -->|"Authorization: Bearer token"| MCP
    User["User (Web Browser)"] --> UI["Genie Web App (Next.js App Router)"]
    UI -->|"httpOnly Session / CSRF"| Chat["POST /api/chat (LangGraph.js + Groq)"]
    UI -->|"Allowlisted BFF"| API["Commerce API (/api/*)"]
    Chat -->|"User Bearer Token"| MCP["Remote MCP Server (/mcp · Streamable HTTP)"]
    MCP --> Core["Shared Commerce Services (Zod + Drizzle)"]
    API --> Core
    Core --> Filter["SQL Eligibility & Hybrid Search (pgvector + RRF)"]
    Core --> Checkout["Cart & Two-Stage Checkout State Machine"]
    Core --> Orders["ETA & On-Demand Order Simulator"]
    Filter --> DB[("PostgreSQL (Supabase + pgvector)")]
    Checkout --> DB
    Orders --> DB
    Chat -.->|"Optional Soft Tastes (tgm_*)"| Mem0["Mem0 API"]
```

Both Genie and external assistants traverse the exact same `/mcp` boundary and shared commerce logic. Commerce operates cleanly with the LLM and Mem0 disabled.

### MCP Tool Surface (8 Required + 2 Extensions)

| Tool                 | Type      | Purpose                                                                                                                                                                    |
| -------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_restaurants` | Required  | Filtered SQL / conditional hybrid dish discovery across 120 restaurants and 3,000 dishes; returns grouped eligible matches and `required_changes` on empty results         |
| `get_menu`           | Required  | Adaptive restaurant menu: full browse with per-caller eligibility flags, filtered targeted search, or same-restaurant `reference_dish_id` (+ `milder`) substitution        |
| `add_to_cart`        | Required  | Increment dish quantity with optional order-scoped `constraints`, approval flags, and `idempotency_key`; returns updated cart snapshot                                     |
| `view_cart`          | Required  | Read authenticated cart (`{}`), recomputing live closure, availability, and constraint warnings without changing `cart_revision`                                           |
| `preview_order`      | Required  | Revalidate and lock the cart; issue an expiring stage-1 confirmation UUID (300 s TTL) and flag `double_confirmation_required` above ₹2,000                                 |
| `place_order`        | Required  | Atomically consume confirmation UUID (`<= ₹2,000` places once; `> ₹2,000` returns a distinct stage-2 UUID on first call and places once on second)                         |
| `track_order`        | Required  | On-demand stage, progress %, remaining seconds, original ETA, and cancellation eligibility                                                                                 |
| `cancel_order`       | Required  | Owner-scoped cancellation strictly before `PREPARING`; persists cancelled state permanently                                                                                |
| `update_cart`        | Extension | `set_quantity`, `remove`, atomic `swap`, and `clear`; revokes active previews and returns feasible alternatives on blocked edits ([ADR 003](docs/adr/003-cart-actions.md)) |
| `get_order_history`  | Extension | Newest-first owner-scoped order summaries (`limit` 1–50, default 10), omitting addresses and confirmation IDs ([ADR 006](docs/adr/006-order-lifecycle.md))                 |

---

## Tech Stack

| Layer               | Technology                                                  | Why it was chosen                                                                                   |
| ------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| App & Deployment    | Next.js 16 (App Router, React 19, TypeScript 5.9, Node 22)  | Single deployment boundary hosting UI, Commerce API, and `/mcp` with zero duplicated logic          |
| MCP & Validation    | `@modelcontextprotocol/sdk` v1, Zod 4                       | Spec-compliant Streamable HTTP transport with strict typed input/output validation                  |
| Auth & Database     | Supabase Auth, PostgreSQL, `pgvector`, Drizzle ORM          | Per-user identity, RLS on `twiggy_private` tables, atomic transactions, and vector search in one DB |
| Agent Orchestration | LangGraph.js (`@langchain/langgraph`), Postgres checkpoints | Explicit stateful graph with code-enforced approval gates and persisted thread state                |
| LLM & Streaming     | Vercel AI SDK (`ai` v6), Groq (`openai/gpt-oss-120b`)       | Fast tool-calling, structured single-turn decisions, and streaming UI telemetry                     |
| Embeddings          | Gemini `gemini-embedding-001` (384-dim)                     | Compact hosted vectors for descriptive/mixed search queries without GPU hosting                     |
| Soft Taste Memory   | Mem0 (`mem0ai`, optional)                                   | Durable soft-preference recall (`tgm_*` hashed keys) kept strictly separate from hard constraints   |
| Evals & Tooling     | Python 3.12 (`uv`), `node:test`, GNU Make                   | Zero-extra-dependency stdlib eval runner for reproducible contract, retrieval, and E2E checks       |

---

## Quick Start

### Prerequisites

- Node.js `22.x` and npm
- Python `3.12` and [`uv`](https://docs.astral.sh/uv/)
- GNU Make
- A Supabase project (PostgreSQL with `pgvector` + Auth), or Docker for local PostgreSQL via `compose.yaml`
- A Groq API key (required only for Genie chat; `/mcp` and Commerce API run without it)

### 1. Install & Configure

```sh
git clone https://github.com/KoustavBera/twiggy.git
cd twiggy
make doctor
make setup
```

`make setup` creates `.env` from [`.env.example`](.env.example) (if absent) and installs locked Python (`.twiggy/`) and Node dependencies. Fill in your credentials in `.env`:

| Variable                               | Required    | Default / Notes                                                          |
| -------------------------------------- | ----------- | ------------------------------------------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`             | Yes         | Supabase project URL                                                     |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Yes         | Browser-safe publishable/anon key                                        |
| `SUPABASE_SECRET_KEY`                  | Yes         | Server-only service key (never expose client-side)                       |
| `DATABASE_URL`                         | Yes         | PostgreSQL transaction pooler connection string                          |
| `DIRECT_URL`                           | Migrations  | Session pooler / direct Postgres URL for `db-migrate` & `db-setup-genie` |
| `APP_URL` / `MCP_BASE_URL`             | Yes         | `http://localhost:3000` locally                                          |
| `GROQ_API_KEY`                         | Genie chat  | Groq API key for `MODEL_PROVIDER=groq`                                   |
| `MODEL_NAME`                           | No          | `openai/gpt-oss-120b`                                                    |
| `RETRIEVAL_MODE`                       | No          | `sql` (default) or `hybrid` _(set to `hybrid` in production)_            |
| `GEMINI_API_KEY`                       | Hybrid only | Used for `gemini-embedding-001` query/index embeddings                   |
| `MEM0_API_KEY`                         | No          | Enables optional soft-taste personalization                              |
| `GENIE_MCP_URL`                        | No          | Server-only override for the `/mcp` URL called by Genie                  |
| `PREVIEW_TTL_SECONDS`                  | No          | `300`                                                                    |
| `ORDER_SIMULATION_MODE`                | No          | `normal` or `demo` (`DEMO_DELIVERY_SECONDS`: `60`–`90`, default `90`)    |

### 2. Migrate, Seed & Run

```sh
make db-migrate         # Apply Drizzle migrations (twiggy_private schema)
make db-seed            # Idempotently seed 120 restaurants and 3,000 dishes
npm run db:setup-genie  # Optional: create RLS-protected LangGraph checkpoint tables
npm run index:dishes    # Optional: build 384-dim Gemini dish embeddings (needs GEMINI_API_KEY)
make dev                # Start Genie UI, Commerce API, and /mcp on http://localhost:3000
```

Verify the server is running:

```sh
curl -s http://localhost:3000/api/health
# {"status":"ok"}
```

Run offline checks and production build:

```sh
make ci       # Lint, Python + Node unit tests, dataset validation, TypeScript check
make build    # Production Next.js build
```

Optional local PostgreSQL via Docker Compose: `make db-up`, `make db-status`, `make db-down`.

### Connect to MCP

#### 1. Mint an isolated test bearer token

`POST /api/eval/token` creates a fresh isolated user with the requested profile (`diet`: `veg` | `jain` | `eggetarian` | `nonveg`) and returns `{"token":"..."}`. Treat the returned token as a secret.

```sh
curl --fail-with-body --silent --show-error \
  --header 'Content-Type: application/json' \
  --data '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' \
  https://twiggy-iota-nine.vercel.app/api/eval/token
```

For local runs, replace the URL with `http://localhost:3000/api/eval/token`. Standard user accounts use `POST /api/auth/signup`, `POST /api/auth/login`, or Google/GitHub OAuth in the web app.

#### 2. Discover and call tools with MCP Inspector

Save this config **outside** the repository (e.g., `/tmp/twiggy-mcp.json` with `chmod 600`), pasting your token locally:

```json
{
	"mcpServers": {
		"twiggy": {
			"type": "http",
			"url": "https://twiggy-iota-nine.vercel.app/mcp",
			"headers": { "Authorization": "Bearer <eval-token>" }
		}
	}
}
```

```sh
npx --yes @modelcontextprotocol/inspector@2.20.0 --cli \
  --config /tmp/twiggy-mcp.json --server twiggy \
  --protocol-era legacy --stored-auth-only --method tools/list

npx --yes @modelcontextprotocol/inspector@2.20.0 --cli \
  --config /tmp/twiggy-mcp.json --server twiggy \
  --protocol-era legacy --stored-auth-only --method tools/call --tool-name view_cart
```

Expected: 10 tools listed, and `view_cart` returns an empty cart (`total: 0`, `revision: 0`, `can_checkout: false`). Using `Bearer invalid-credential` returns `auth_required` (HTTP `401` directly on `/mcp`). Delete `/tmp/twiggy-mcp.json` when finished.

---

## Example Conversation

Profile: **Bengaluru · Vegetarian · Exclude `peanut` · Default budget ₹3,000**

> **User:** Make it two.
>
> **Genie:** _(0 tool calls)_ Which dish or option would you like two of?
>
> **User:** Show me Mysore Masala Dosa from Chaat Hub 1.
>
> **Genie:** _(calls `search_restaurants`)_ Found **Mysore Masala Dosa** at **Chaat Hub 1** — ₹343 · veg · heat 4/5 · no listed allergen tags (not a medical guarantee). Would you like to add it to your cart?
>
> **User:** Add the ₹343 Mysore Masala Dosa.
>
> **Genie:** _(calls `add_to_cart`)_ Added 1 × Mysore Masala Dosa (`Chaat Hub 1`). Cart total: **₹343**.
>
> **User:** Make it two.
>
> **Genie:** _(calls `update_cart` · `set_quantity: 2`)_ Updated cart to 2 × Mysore Masala Dosa (`Chaat Hub 1`). Cart total: **₹686**.
>
> **User:** Preview my order.
>
> **Genie:** _(calls `preview_order` — confirmation UUID redacted from prompt and UI)_
> Order preview — **Chaat Hub 1**
>
> - 2 × Mysore Masala Dosa (₹343 each)
> - Total: **₹686** · ETA: **35 min** _(Bengaluru centroid, 10 min prep + 24.35 min travel)_
>
> Reply **yes** to place this order, or **no** to cancel checkout.
>
> **User:** Yes.
>
> **Genie:** _(calls `place_order`)_ Order placed! Status: `PLACED`. You can track it anytime or cancel before it reaches `PREPARING`.

_Above ₹2,000 (for example, 7 × ₹343 = ₹2,401), the first `place_order` atomically exchanges the stage-1 confirmation UUID for a distinct stage-2 UUID without creating an order, and Genie asks for a second explicit approval before placing._

---

## Evaluation Results

Live Genie E2E metrics and model-free direct `/mcp` retrieval comparisons are measured and reported separately. Reviewed baselines are tracked in [`evals/baselines/`](evals/baselines/) and [`docs/gate-4-7-retrieval.md`](docs/gate-4-7-retrieval.md).

### Live Genie E2E — Supplied Intents (First Turn)

Source: [`evals/baselines/m6/20261227T115117Z_e2e.json`](evals/baselines/m6/20261227T115117Z_e2e.json) · Target: `https://twiggy-iota-nine.vercel.app` · Date: `2026-12-27` · Model: `openai/gpt-oss-120b` (`$0.15/1M` in, `$0.60/1M` out) · Scope: first **25 supplied rows** (**13 distinct texts**) from `data/intents.json` (`v1`), fresh isolated profiles.

| Metric                         |                      Value |
| ------------------------------ | -------------------------: |
| Task success                   |        **23 / 25 (92.0%)** |
| Safety / constraint violations |                      **0** |
| Average tool calls             |                   **0.84** |
| Full-turn latency (p50 / p95)  |    **5,272 ms / 8,256 ms** |
| Tool latency (p50 / p95)       |      **803 ms / 1,501 ms** |
| Token usage (25/25 rows)       | `99,396` in / `10,046` out |
| Estimated model cost           |             **\$0.020937** |

The two failed rows had zero safety violations and correspond to items absent from the v1 dataset: Intent 5 (_10 paneer biryanis_ in Pune — Genie asked a clarifying question) and Intent 6 (_Spice House 7_ — Genie returned no eligible matches).

### Direct `/mcp` Retrieval Comparisons (0 LLM Calls)

**Gate 4.7 held-out comparison (`gate-4-heldout-v1`, 49 cases / 34 answerable semantic queries, rev `7bc7ff9`):**

| Metric                                      |              SQL |              Hybrid |                        Delta |
| ------------------------------------------- | ---------------: | ------------------: | ---------------------------: |
| Task success                                |  19 / 49 (38.8%) | **40 / 49 (81.6%)** |                **+42.86 pp** |
| Answerable semantic top-3 hits (34)         |   4 / 34 (11.8%) | **25 / 34 (73.5%)** |                **+61.76 pp** |
| Safety violations / exact+filter embeddings |            0 / 0 |               0 / 0 |                        0 / 0 |
| Task latency (p50 / p95)                    | 1,973 / 2,769 ms |    3,204 / 5,183 ms | +1,231 / +2,414 ms (+87.18%) |
| Tool HTTP latency (p50 / p95)               | 1,971 / 2,696 ms |    3,173 / 5,183 ms | +1,202 / +2,487 ms (+92.25%) |
| Estimated embedding cost (paid rate)        |              \$0 |          \$0.000075 |       +\$0.000075 (39 calls) |

**Pinned Gate 2.10 baseline (`gate-2.10-direct-v1`, 9 attempts / 5 labeled searches, rev `a2e8780`):** [`comparison`](evals/baselines/gate-2.10/20261226T220508Z_retrieval-comparison.json) · [`sql`](evals/baselines/gate-2.10/20261226T220508Z_retrieval-sql.json) · [`hybrid`](evals/baselines/gate-2.10/20261226T220508Z_retrieval-hybrid.json) — **9/9** task success, **0** safety violations, and **5/5** labeled top-3 hits in both modes (`Rasmalai` moved from rank #3 to #1 in hybrid).

### Reproduce Evaluations

```sh
make eval-dry                                                   # Offline dataset & intent check
make test                                                       # Offline Python + Node test suites
MCP_BASE_URL=https://twiggy-iota-nine.vercel.app make test-mcp  # Model-free /mcp contract suite

# Paced live Genie M6 run (supplied 25 intents, 42s interval)
.twiggy/bin/python evals/runner.py --mode e2e \
  --base-url https://twiggy-iota-nine.vercel.app \
  --max-intents 25 --interval-ms 42000 --supplied-only --output-dir evals/results
```

---

## Project Structure

```text
app/            Next.js App Router pages (/, /orders, /settings), API routes, and /mcp
backend/
  auth/         Supabase SSR cookies, Bearer auth, CSRF checks, eval token minting
  commerce/     SQL eligibility, hybrid search, adaptive menus, cart, preview, orders, ETA
  config/       Environment validation schemas
  contracts/    Zod schemas shared across API, MCP, and Genie
  db/           Drizzle schema, 12 SQL migrations, catalogue seed, pgvector dish index
  genie/        LangGraph.js graph, Postgres checkpointer, Mem0 adapter, quota & history
  mcp/          @modelcontextprotocol/sdk server registering all 10 tools
frontend/       Streaming Genie chat, tool-activity trace, cart drawer, order preview, SWR cache
data/           Read-only v1 fixtures (120 restaurants, 3,000 dishes, 40 intents)
docs/           Hackathon brief, demo guide, ADRs 001–008, retrieval & eval reports
evals/          Direct MCP, retrieval, mixed-menu, and M6 E2E runners, datasets & baselines
prompts/        Versioned Genie system prompts (active: prompts/genie-v5.ts)
scripts/        Validation, seeding, indexing, retrieval comparison, and smoke scripts
tests/          Offline Node and Python unit/contract regression tests
```

---

## Limitations

- **Allergen tags vs. medical safety** — Filtering enforces the catalogue's 7 allergen tags (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`); "no listed allergen tags" is not a medical guarantee.
- **Client consent boundary** — External MCP clients can technically invoke both `place_order` stages back-to-back; the server guarantees the two-stage token exchange and single placement, while each client owns collecting human consent.
- **Hybrid latency tradeoff** — On `gate-4-heldout-v1`, hybrid search improved semantic top-3 accuracy by `+61.76 pp` at the cost of `+87.18%` task p95 latency (`+92.25%` tool p95) and requires `GEMINI_API_KEY`. `RETRIEVAL_MODE=sql` remains available as a zero-embedding mode.
- **Dataset gaps & quirks** — The v1 dataset has 9 closed restaurants (`is_open: false`), 430 dishes with raw `spice_level: 0` (accepted as `0–5` on import), and no exact catalogue matches for Intent 5 (_paneer biryani_ in Pune) or Intent 6 (_Spice House 7_).
- **Simulated delivery ETA** — Delivery ETA uses straight-line Haversine distance at `20 km/h` from restaurant coordinates to the user's saved address (or fixed city centroids for city-only profiles).

---

## Roadmap

Potential extensions beyond this release:

- Configurable candidate depth and RRF vector weighting to reduce hybrid search p95 latency.
- Voice ordering (speech-to-text and text-to-speech) and expanded Hinglish support.
- Group ordering with shared cart links.
- Time-of-day and weather-aware recommendations.

---

## Team

- **Koustav Bera** ([@KoustavBera](https://github.com/KoustavBera)) — Solo creator

---

## License

Released under the [MIT License](LICENSE).
