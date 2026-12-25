# Twiggy

Twiggy is a food discovery and ordering application that combines a conversational assistant with an MCP-based commerce interface. It provides tools for finding restaurants and dishes, managing a cart, reviewing and approving orders, tracking deliveries, and cancelling eligible orders.

The project is built around shared commerce rules so that the web experience and external MCP clients use the same catalogue data, constraints, pricing, and checkout behavior.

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

## License

This project is available under the [MIT License](LICENSE).
