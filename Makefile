.DEFAULT_GOAL := help

UV ?= uv
PYTHON ?= $(UV) run python
COMPOSE ?= docker compose
FRONTEND_DIR ?= frontend
BACKEND_DIR ?= backend
EVAL_RESULTS_DIR ?= evals/results

.PHONY: help setup install env \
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

setup: env install ## Bootstrap .env and install workspace dependencies
	@echo "Setup complete. Edit .env with your credentials, then run: make eval-dry"

env: ## Create .env from .env.example if it does not exist
	@if [ ! -f .env ]; then \
		cp .env.example .env && echo "Created .env from .env.example"; \
	else \
		echo ".env already exists (left unchanged)"; \
	fi

install: ## Install Python eval tooling (and Node deps once package.json exists)
	$(UV) sync
	@if [ -f package.json ]; then npm ci; fi
	@if [ -f $(FRONTEND_DIR)/package.json ]; then npm --prefix $(FRONTEND_DIR) ci; fi
	@if [ -f $(BACKEND_DIR)/package.json ]; then npm --prefix $(BACKEND_DIR) ci; fi

##@ Development

dev: ## Start the app development server (single Next.js deployment)
	@if [ -f $(FRONTEND_DIR)/package.json ]; then \
		npm --prefix $(FRONTEND_DIR) run dev; \
	elif [ -f package.json ]; then \
		npm run dev; \
	else \
		echo "App not initialized yet (Gate 1). See docs/roadmap.md."; exit 1; \
	fi

dev-frontend: ## Start Genie frontend dev server
	@if [ -f $(FRONTEND_DIR)/package.json ]; then \
		npm --prefix $(FRONTEND_DIR) run dev; \
	else \
		echo "$(FRONTEND_DIR)/package.json not found yet (Gate 4)."; exit 1; \
	fi

dev-backend: ## Start backend/commerce dev process (if split locally)
	@if [ -f $(BACKEND_DIR)/package.json ]; then \
		npm --prefix $(BACKEND_DIR) run dev; \
	else \
		echo "$(BACKEND_DIR)/package.json not found yet (Gate 1)."; exit 1; \
	fi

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

db-migrate: ## Apply database migrations (Drizzle)
	@if [ -f $(BACKEND_DIR)/package.json ]; then \
		npm --prefix $(BACKEND_DIR) run db:migrate; \
	elif [ -f package.json ]; then \
		npm run db:migrate; \
	else \
		echo "Database migrations not wired yet (Gate 1)."; exit 1; \
	fi

db-seed: ## Seed restaurants (R001-R120) and dishes (D0001-D3000)
	@if [ -f $(BACKEND_DIR)/package.json ]; then \
		npm --prefix $(BACKEND_DIR) run db:seed; \
	elif [ -f package.json ]; then \
		npm run db:seed; \
	else \
		echo "Database seed script not wired yet (Gate 1). Run 'make validate-data' to check source files."; exit 1; \
	fi

db-reset: ## Reset local database volume, restart, migrate, and seed
	$(COMPOSE) down -v
	$(COMPOSE) up -d db
	$(MAKE) db-migrate
	$(MAKE) db-seed

##@ Quality & Testing

validate-data: ## Validate bundled catalogue JSON files and anomalies
	$(PYTHON) scripts/validate_data.py

lint: ## Run linters across Python and initialized Node packages
	$(PYTHON) -m compileall -q evals scripts tests
	@if [ -f $(FRONTEND_DIR)/package.json ]; then npm --prefix $(FRONTEND_DIR) run lint; fi
	@if [ -f $(BACKEND_DIR)/package.json ]; then npm --prefix $(BACKEND_DIR) run lint; fi

format: ## Format code for initialized Node packages (and check Python syntax)
	@if [ -f $(FRONTEND_DIR)/package.json ]; then npm --prefix $(FRONTEND_DIR) run format --if-present; fi
	@if [ -f $(BACKEND_DIR)/package.json ]; then npm --prefix $(BACKEND_DIR) run format --if-present; fi
	@echo "Format check complete."

typecheck: ## Run TypeScript typechecks for initialized packages
	@if [ -f $(FRONTEND_DIR)/package.json ]; then npm --prefix $(FRONTEND_DIR) run typecheck --if-present; fi
	@if [ -f $(BACKEND_DIR)/package.json ]; then npm --prefix $(BACKEND_DIR) run typecheck --if-present; fi
	@echo "Typecheck complete."

test: test-unit ## Run default test suite (offline unit & contract checks)

test-unit: ## Run offline Python unit tests and dataset validation
	$(PYTHON) -m unittest discover -s tests -p "test_*.py" -v

test-mcp: ## Run direct MCP contract tests (no model required)
	$(PYTHON) evals/runner.py --mode direct

test-e2e: ## Run end-to-end tests against running Genie + MCP deployment
	$(PYTHON) evals/runner.py --mode e2e

##@ Evaluation

eval-dry: ## Validate data and summarize intent coverage offline (no API keys needed)
	$(PYTHON) evals/runner.py --mode dry-run

eval-direct: ## Run direct MCP contract evaluations against MCP_BASE_URL
	$(PYTHON) evals/runner.py --mode direct

eval: ## Run full evaluation harness (writes timestamped report to evals/results/)
	$(PYTHON) evals/runner.py --mode e2e --output-dir $(EVAL_RESULTS_DIR)

##@ Build & CI

build: ## Build production deployment artifacts
	@if [ -f $(FRONTEND_DIR)/package.json ]; then \
		npm --prefix $(FRONTEND_DIR) run build; \
	elif [ -f package.json ]; then \
		npm run build; \
	else \
		echo "Nothing to build yet (Gate 1). Validating Python modules instead."; \
		$(PYTHON) -m compileall -q evals scripts tests; \
	fi

ci: validate-data lint typecheck test-unit eval-dry ## Run offline CI verification suite

clean: ## Remove generated caches and temporary artifacts
	rm -rf .pytest_cache .ruff_cache .mypy_cache __pycache__
	find evals scripts tests -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
	find $(EVAL_RESULTS_DIR) -type f -name "*.json" -not -name ".gitkeep" -delete 2>/dev/null || true
