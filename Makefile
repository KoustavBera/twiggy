.DEFAULT_GOAL := help

UV ?= uv
export UV_CACHE_DIR ?= $(CURDIR)/.uv-cache
export UV_PROJECT_ENVIRONMENT := .twiggy
PYTHON := $(UV_PROJECT_ENVIRONMENT)/bin/python
COMPOSE ?= docker compose
EVAL_RESULTS_DIR ?= evals/results

.PHONY: doctor venv install-python install-embeddings check-app help setup install env \
	dev dev-frontend dev-backend dev-mcp \
	db-up db-down db-status db-migrate db-seed db-reset \
	lint format typecheck \
	test test-unit test-mcp test-e2e \
	eval eval-dry eval-direct \
	build ci clean validate-data

help: ## Show available make targets
	@awk 'BEGIN {FS = ":.*##"; printf "\nTwiggy Genie — Available Commands\n\n"} \
		/^[a-zA-Z0-9_-]+:.*##/ { printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2 } \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) }' $(MAKEFILE_LIST)
	@echo ""

##@ Setup

doctor: ## Show local tooling and file status without printing secrets
	@$(UV) --version
	@if [ -x "$(PYTHON)" ]; then $(PYTHON) --version; else echo "Run make venv"; fi
	@for tool in node npm docker; do if command -v $$tool >/dev/null; then echo "$$tool: $$($$tool --version)"; else echo "$$tool unavailable"; fi; done
	@for file in .env package.json package-lock.json; do if [ -f "$$file" ]; then echo "$$file present"; else echo "$$file absent"; fi; done

setup: env install ## Prepare workspace without replacing .env

env: ## Create a private .env only if absent
	@if [ ! -e .env ]; then (umask 077; set -C; cat .env.example > .env) && echo "Created .env"; else echo "Keeping existing .env"; fi

venv: ## Create or verify .twiggy without shell activation
	@if [ ! -x "$(PYTHON)" ]; then $(UV) venv --python "$$(cat .python-version)" "$(UV_PROJECT_ENVIRONMENT)"; fi
	@$(PYTHON) -c 'import sys; sys.exit(0 if sys.version_info[:2] == (3, 12) else "Expected Python 3.12 in .twiggy")'

install: install-python ## Install locked Python and root Node dependencies
	@if [ -f package.json ]; then npm ci; else echo "Node app not initialized yet."; fi

install-python: venv ## Install from uv.lock via uv pip
	@set -eu; req=$$(mktemp); trap 'rm -f "$$req"' EXIT; \
	$(UV) export --locked --no-emit-project --no-header --format requirements-txt > "$$req"; \
	if [ -s "$$req" ]; then $(UV) pip install --python "$(PYTHON)" -r "$$req"; \
	else echo "Python tooling uses the standard library only."; fi

install-embeddings: venv ## Install the optional locked CPU encoder for catalogue indexing
	@set -eu; req=$$(mktemp); trap 'rm -f "$$req"' EXIT; \
	$(UV) export --locked --extra embeddings --no-emit-project --no-header --format requirements-txt > "$$req"; \
	$(UV) pip install --python "$(PYTHON)" --index https://download.pytorch.org/whl/cpu --index-strategy unsafe-first-match --require-hashes -r "$$req"

##@ Development

check-app:
	@test -f package.json || { echo "Root Next.js app missing. See Gate 1 in docs/roadmap.md."; exit 1; }

dev: check-app ## Start Genie, Commerce API and /mcp together
	npm run dev

dev-frontend dev-backend: dev

dev-mcp: ## Open MCP Inspector instructions for local /mcp testing
	@echo "Connect MCP Inspector to: $${MCP_BASE_URL:-http://localhost:3000}/mcp"
	@echo "Run: npx @modelcontextprotocol/inspector"

##@ Database

db-up: ## Start local PostgreSQL container via Docker Compose
	$(COMPOSE) up -d db

db-down: ## Stop local Docker Compose services
	$(COMPOSE) down

db-status: ## Check local Docker Compose service status
	$(COMPOSE) ps

db-migrate: check-app ## Apply Drizzle migrations to the configured database
	npm run db:migrate

db-seed: check-app validate-data ## Seed the configured database
	npm run db:seed

db-reset: ## Delete and recreate local Postgres only (requires CONFIRM_RESET=local)
	@test "$(CONFIRM_RESET)" = local || { echo "This destroys local data. To proceed set CONFIRM_RESET=local."; exit 1; }
	$(COMPOSE) down -v
	$(COMPOSE) up -d --wait db
	@echo "Local database recreated. Check the connection target before migrating or seeding."

##@ Quality & Testing

validate-data lint test-unit test-mcp test-e2e eval-direct eval: | venv

validate-data: ## Validate bundled catalogue JSON files and anomalies
	$(PYTHON) scripts/validate_data.py

lint: ## Check Python syntax and run Node lint when initialized
	$(PYTHON) -m compileall -q evals scripts tests
	@if [ -f package.json ]; then npm run lint; fi

format: check-app ## Format the Node app
	npm run format

typecheck: check-app ## Check TypeScript
	npm run typecheck

test: test-unit ## Run offline Python and initialized Node tests
	@if [ -f package.json ]; then npm test; fi

test-unit: ## Run offline Python unit tests and dataset validation
	$(PYTHON) -m unittest discover -s tests -p "test_*.py" -v

test-mcp: ## Run direct MCP contract tests (no model required)
	$(PYTHON) evals/runner.py --mode direct

test-e2e: ## Run end-to-end tests against running Genie + MCP deployment
	$(PYTHON) evals/runner.py --mode e2e

##@ Evaluation

eval-dry: validate-data ## Validate data and summarize intent coverage offline (no API keys needed)
	$(PYTHON) evals/runner.py --mode dry-run

eval-direct: ## Run direct MCP contract evaluations against MCP_BASE_URL
	$(PYTHON) evals/runner.py --mode direct

eval: ## Run full evaluation harness (writes timestamped report to evals/results/)
	$(PYTHON) evals/runner.py --mode e2e --output-dir $(EVAL_RESULTS_DIR)

##@ Build & CI

build: check-app ## Build the production app
	npm run build

ci: lint test eval-dry ## Run offline checks including TypeScript when initialized
	@if [ -f package.json ]; then $(MAKE) typecheck; else echo "No Node app yet — Python checks only."; fi

clean: ## Remove Python caches and preserve evaluation reports
	rm -rf .pytest_cache .ruff_cache .mypy_cache __pycache__
	find evals scripts tests -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
