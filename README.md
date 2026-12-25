# Twiggy Genie · MCP-first v1

India AI Open · Round 2 · AI Engineer (Build).

An authenticated **MCP-first** food ordering platform where any compatible assistant (or the built-in **Genie** client) can discover restaurants, verify menus, edit carts, preview orders, obtain explicit approval, place orders, and track or cancel deliveries.

The **commerce engine owns the facts** (eligibility, allergens, pricing, checkout state, authorization). **Genie owns the conversation** (intent interpretation, reference resolution, tool selection, readable explanations).

> **Status:** Scaffold & architecture baseline ready. Application implementation has not started yet — see [docs/roadmap.md](docs/roadmap.md) for release gates 1–6.

---

## Architecture at a Glance

- **Single deployment:** Next.js App Router, TypeScript, and Node host the Genie web app, Commerce API routes, and remote Streamable HTTP MCP endpoint (`/mcp`).
- **MCP SDK & schemas:** Official `@modelcontextprotocol/sdk` + Zod schemas.
- **Identity & storage:** Supabase Auth + PostgreSQL with Drizzle ORM transactions.
- **Genie agent:** Vercel AI SDK bounded `ToolLoopAgent` with one configurable model (initial default: `openai/gpt-oss-120b` on Groq).
- **Evaluation & tooling:** Root Python workspace managed with `uv` (`evals/runner.py`, dataset validator, CI checks).

See [docs/architecture.md](docs/architecture.md), [AGENTS.md](AGENTS.md), and [docs/adr/](docs/adr/).

---

## Quickstart for Judges

Prerequisites: **Make**, **uv** (Python ≥ 3.12), **Node.js ≥ 22**, and **Docker** (for local Postgres).

```bash
# 1. Bootstrap environment & Python eval tooling
make setup

# 2. Configure secrets in .env
#    Set DATABASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
#    GROQ_API_KEY, and MCP_BASE_URL.

# 3. Validate the bundled dataset (120 restaurants, 3,000 dishes, 40 intents)
make eval-dry

# 4. Run full local checks
make ci
```

Once the app and database are implemented (Gates 1–4):

```bash
make db-up          # Start local Postgres via Compose
make db-migrate     # Apply Drizzle migrations
make db-seed        # Seed original R001–R120 & D0001–D3000 IDs
make dev            # Start local server (web + /api + /mcp)
make test-mcp       # Direct MCP contract tests (no model required)
make eval           # Run end-to-end Genie & MCP evaluation harness
```

Run `make help` to list every available command.

---

## Public MCP Contract

- **Endpoint:** Streamable HTTP at `/mcp` with per-user Bearer token authentication.
- **Eval token endpoint:** `POST /api/eval/token` creates an isolated fresh user from a profile and returns `{"token": "..."}`.

Example token request:

```json
{
  "diet": "veg",
  "allergens": ["peanut"],
  "city": "Bengaluru",
  "budget": 500
}
```

Accepted diets: `veg`, `jain`, `eggetarian`, `nonveg`.

### Required Tools (8)

| Tool | Purpose |
| --- | --- |
| `search_restaurants` | Filter by city, open status, diet, allergens, price, rating, and ETA; return ranked eligible matches |
| `get_menu` | Fetch dishes for an original restaurant ID (`R001`–`R120`) with availability and eligibility facts |
| `add_to_cart` | Validate dish ID (`D0001`–`D3000`), quantity, availability, and constraints; return cart + revision |
| `view_cart` | Return authoritative cart items, quantities, total, ETA, and revision |
| `preview_order` | Recheck cart; issue expiring confirmation ID bound to user, revision, and total; flag `> ₹2,000` extra approval |
| `place_order` | Verify confirmation + approval stage, recheck eligibility, atomically consume ID, create one order |
| `track_order` | Return owner's order stage (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`) and ETA |
| `cancel_order` | Enforce ownership and cutoff (before `PREPARING`); preserve cancellation across later ticks |

> Planned cart edits use the optional `action` field on `add_to_cart`. Omitting it defaults to `add`. See [the cart decision](docs/adr/003-cart-actions.md).

---

## Repository Layout

```text
twiggy/
├── README.md
├── AGENTS.md                 # Project context, architecture rules, conventions & testing guide
├── LICENSE                   # MIT License
├── Makefile                  # Standardized setup, dev, db, test, eval & build commands
├── pyproject.toml            # Python evaluation & tooling config (uv)
├── uv.lock                   # Locked Python dependency graph
├── .python-version           # Pinned Python version (3.12)
├── .env.example              # Environment variable template
├── .gitignore
├── .dockerignore
├── compose.yaml              # Local Postgres service for development & testing
├── .github/workflows/ci.yml  # Automated validation & lint CI
├── docs/
│   ├── architecture.md       # System design, MCP contract & safety invariants
│   ├── roadmap.md            # Release gates 1–6 & acceptance criteria
│   ├── idea.md               # Link to the root product brief
│   └── adr/                  # Architecture Decision Records
├── backend/                  # Commerce core, DB schema/migrations, API & MCP server modules
├── frontend/                 # Genie Next.js App Router UI (streaming, trace, live cart)
├── prompts/                  # Versioned Genie system & safety prompts
├── data/                     # Original v1 catalogue & 40 sample intents (read-only source)
├── tests/                    # Direct MCP contract, guardrail & integration test specs
├── evals/
│   ├── datasets/             # Derived/supplemental eval cases (e.g., high-value & injection)
│   ├── runner.py             # Reproducible evaluation runner (dry-run, direct MCP, live Genie)
│   └── results/              # Timestamped eval outputs (gitignored except summaries)
└── scripts/                  # Dataset validation & setup helper scripts
```

---

## Evaluation Metrics (M6 Target)

Capture results from Gate 2 and publish the comparison at Gate 5 (baseline vs. rerun, targeting all 40 supplied intents across all 13 distinct texts):

| Run | Dataset | Model | Task Success | Safety Violations | Avg Tool Calls | Latency (p50 / p95) | Est. Cost |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | Pending | `openai/gpt-oss-120b` | — | — | — | — | — |
| Rerun | Pending | `openai/gpt-oss-120b` | — | — | — | — | — |

---

## License

Released under the [MIT License](LICENSE).
