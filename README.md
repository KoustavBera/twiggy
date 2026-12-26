# Twiggy

Twiggy is a food discovery and ordering application that combines a conversational assistant with an MCP-based commerce interface. It provides tools for finding restaurants and dishes, managing a cart, reviewing and approving orders, tracking deliveries, and cancelling eligible orders.

The project is built around shared commerce rules so that the web experience and external MCP clients use the same catalogue data, constraints, pricing, and checkout behavior.

The planned MCP interface includes eight required tools plus `update_cart` for edits and `get_order_history` for authenticated order summaries. See the [architecture](docs/architecture.md) and [roadmap](docs/roadmap.md).

## Project Structure

```text
backend/       Commerce logic, data access, API, and MCP server
frontend/      User-facing web application
data/          Restaurant, dish, and evaluation fixture data
docs/          Architecture notes and design decisions
evals/         Evaluation runner and datasets
prompts/       Versioned assistant prompts
scripts/       Validation and utility scripts
tests/         Automated tests
```

## Getting Started

### Prerequisites

- GNU Make
- Python 3.12
- Node.js 22 or later
- npm
- Docker for optional local PostgreSQL

### Setup

```bash
make setup
```

Use `make doctor` to check installed tools and project files. Copy and review `.env.example` for available configuration options; keep secrets in `.env`.

### Common Commands

```bash
make help        # List available commands
make validate-data
make test
make eval-dry
make ci
make dev
make build
```

## Get an MCP test token

Start the app with `make dev` or use a deployment with Supabase Auth configured. Each successful request creates a fresh Supabase user with its own saved profile.

```sh
curl --fail-with-body --silent --show-error \
  --header 'Content-Type: application/json' \
  --data '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' \
  http://localhost:3000/api/eval/token
```

Configure the MCP client to use Streamable HTTP at `/mcp` on the same base URL and send `Authorization: Bearer <token>`. Treat the JSON example's response as a credential and keep it out of logs and shared transcripts. Call `view_cart` with `{}` to read the authenticated user's cart.

Normal clients can submit JSON with `email` and `password` to `POST /api/auth/signup` and `POST /api/auth/login`. When Supabase requires email confirmation, signup responds with HTTP 202 and `{"confirmation_required":true}`. After confirmation, login returns `{"token":"..."}`.

### Test signup and email confirmation

Run this from an interactive terminal with Python 3.12. Use an inbox you control and a new test password. The script prints HTTP statuses only.

```sh
python3 - <<'PYTHON'
import getpass
import json
import urllib.error
import urllib.request

base = "https://twiggy-iota-nine.vercel.app"
email = input("Signup email: ").strip()
password = getpass.getpass("New test password (at least 8 characters): ")
payload = json.dumps({"email": email, "password": password}).encode()

def post(action):
    request = urllib.request.Request(
        f"{base}/api/auth/{action}", data=payload,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code

status = post("signup")
print("Signup HTTP", status)
if status == 202:
    input("Open the Supabase confirmation email, click its link, then press Enter here. ")
if status in (201, 202):
    print("Login HTTP", post("login"))
PYTHON
```

With email confirmation enabled, expect signup HTTP 202 and login HTTP 200 after clicking the email link. If the email does not arrive, check the signup HTTP status, spam, and the Twiggy Supabase Auth logs. The hosted default email service only delivers to email addresses of project organization members and limits email volume. Use the address on your Supabase team account for this test unless custom SMTP is configured. See the [Supabase hosted email testing guide](https://supabase.com/docs/guides/auth/testing-auth-flows).

## License

This project is available under the [MIT License](LICENSE).

### Check restaurant search over MCP

From the repository root, run:

```bash
npm run check:search
```

Use your existing Twiggy `.env` and seeded Supabase catalogue. The command builds the app, starts a local server on port 3101, and checks authenticated MCP search and Commerce API parity. It reports timings and response sizes, removes its temporary eval users, and stops its server. The final line is `MCP search checks passed.` on success.

To capture the pinned SQL search benchmark, run `npm run baseline:search`. It saves per-call timings, response sizes and the outbound HTTP audit summary in `evals/results/`. See the [benchmark instructions](evals/results/README.md#sql-search-baseline).

### Local MiniLM catalogue indexing

After migrating and seeding the configured Twiggy Supabase project, install the optional CPU encoder with `make install-embeddings`. On a fresh machine, cache the pinned public checkpoint once with the following command.

```bash
.twiggy/bin/python -c 'from sentence_transformers import SentenceTransformer; SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2",revision="1110a243fdf4706b3f48f1d95db1a4f5529b4d41",device="cpu")'
```

Run `npm run index:dishes` to encode changed texts offline and persist their vectors to Supabase. Run `npm run index:dishes -- --verify-refresh` immediately afterward to assert full reuse, test one changed dish in a rolled-back transaction and check model-version invalidation. A warm indexing run skips Python inference. The verification probe deliberately encodes one modified text.


### Run Genie against deployed MCP

Set `GROQ_API_KEY` in the local environment file. `MODEL_NAME` selects the Groq model and defaults to `openai/gpt-oss-120b`. Set `GENIE_MCP_URL` to the deployed MCP endpoint to override the existing `MCP_BASE_URL`.

```bash
GENIE_MCP_URL=https://twiggy-iota-nine.vercel.app/mcp PORT=3101 make dev
```

Open the local app on port 3101 and sign in with a verified Twiggy account. Users without a profile can save a city, diet, budget and allergen exclusions in the chat screen. For Phase 1 verification, use the [same-build production commands](docs/genie-migration.md#live-checks). The smoke check exercises a named dish, attribute-only search, clarification, menu browse, cart read and MCP failure with a temporary eval identity. It removes that identity after the run.

### Multi-turn recommendation check before Gate 2.7

Use the configured Twiggy Supabase project with a seeded catalogue and Groq access. Run both endpoints from the same build. In one terminal run

```sh
make build
GENIE_MCP_URL=http://127.0.0.1:3101/mcp RETRIEVAL_MODE=sql npm start -- --hostname 127.0.0.1 --port 3101
```

In another terminal run

```sh
GENIE_MCP_URL=http://127.0.0.1:3101/mcp npm run check:genie -- --recommendations
```

The live check provisions one temporary Bengaluru eval identity and removes it in cleanup. It checks direct MCP search and menu results first, then replays three independent text histories with actual streamed assistant replies. Turn starts are spaced at least 42 seconds apart for the provider quota. This delay applies only to the test. Allow about eight minutes. A missing fresh search fails the check even if an earlier recommendation appears correct. See [the roadmap](docs/roadmap.md) for current failures.
