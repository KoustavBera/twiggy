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
