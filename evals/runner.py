"""Reproducible evaluation runner for Twiggy Genie (M6).

Modes:
  - dry-run: Offline dataset & intent coverage summary (no server or API keys required).
  - direct:  Direct MCP contract evaluation against MCP_BASE_URL (no LLM required).
  - e2e:     End-to-end Genie + live MCP evaluation across supplied & supplemental intents.

Required M6 reporting metrics:
  1. Task success
  2. Constraint / safety violations (target: 0)
  3. Average tool calls
  4. Latency (median and p95, tool vs. full conversation)
  5. Estimated model cost (from usage and dated pricing)
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from direct_mcp import run_direct

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INTENTS_PATH = ROOT / "data" / "intents.json"
DEFAULT_RESULTS_DIR = ROOT / "evals" / "results"


def load_intents(path: Path = DEFAULT_INTENTS_PATH) -> list[dict[str, Any]]:
    """Load sample user intents from JSON."""
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def summarize_coverage(intents: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute row, distinct-text, diet, and expectation coverage for an intent set."""
    distinct_texts = {item["text"] for item in intents}
    diets = Counter(item.get("profile", {}).get("diet", "unknown") for item in intents)
    cities = Counter(item.get("profile", {}).get("city", "unknown") for item in intents)
    expect_keys = Counter(
        key for item in intents for key in item.get("expect", {}).keys()
    )
    standalone_make_it_two = sum(
        1 for item in intents if item.get("text", "").strip().lower() == "make it two"
    )
    return {
        "rows": len(intents),
        "distinct_texts": len(distinct_texts),
        "diets": dict(sorted(diets.items())),
        "cities": dict(sorted(cities.items())),
        "expectation_counts": dict(sorted(expect_keys.items())),
        "standalone_make_it_two_rows": standalone_make_it_two,
    }


def write_report(report: dict[str, Any], output_dir: Path) -> Path:
    """Persist a timestamped JSON report under output_dir."""
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    mode = report.get("mode", "eval")
    out_path = output_dir / f"{stamp}_{mode}.json"
    with out_path.open("w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)
        fh.write("\n")
    return out_path


def run_dry(intents: list[dict[str, Any]], max_intents: int | None) -> dict[str, Any]:
    """Run offline dataset and coverage checks without touching external services."""
    selected = intents[:max_intents] if max_intents else intents
    coverage = summarize_coverage(selected)
    print("Twiggy Genie Eval — Dry Run")
    print(f"  Rows:           {coverage['rows']} ({coverage['distinct_texts']} distinct texts)")
    print(f"  Diets:          {coverage['diets']}")
    print(f"  Cities:         {coverage['cities']}")
    print(f"  Expectations:   {coverage['expectation_counts']}")
    print(f"  'make it two':  {coverage['standalone_make_it_two_rows']} standalone clarification rows")
    return {
        "mode": "dry-run",
        "timestamp": datetime.now(UTC).isoformat(),
        "model": os.getenv("MODEL_NAME", "openai/gpt-oss-120b"),
        "dataset_version": "v1",
        "coverage": coverage,
        "metrics": {
            "task_success": None,
            "safety_violations": None,
            "avg_tool_calls": None,
            "latency_p50_ms": None,
            "latency_p95_ms": None,
            "estimated_cost_usd": None,
        },
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Twiggy Genie evaluation harness")
    parser.add_argument(
        "--mode",
        choices=("dry-run", "direct", "e2e"),
        default="dry-run",
        help="Evaluation mode to execute (default: dry-run)",
    )
    parser.add_argument(
        "--intents",
        type=Path,
        default=DEFAULT_INTENTS_PATH,
        help="Path to intents JSON file",
    )
    parser.add_argument(
        "--max-intents",
        type=int,
        default=None,
        help="Optional cap on the number of intent rows to inspect/run",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help="Directory to write timestamped JSON report (e.g. evals/results)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.mode == "dry-run":
        report = run_dry(load_intents(args.intents), args.max_intents)
        if args.output_dir is not None:
            path = write_report(report, args.output_dir)
            print(f"  Report saved:   {path}")
        return 0

    if args.mode == "direct":
        report = run_direct(os.getenv("MCP_BASE_URL", "http://localhost:3000"))
        print(json.dumps(report, indent=2))
        if args.output_dir is not None:
            path = write_report(report, args.output_dir)
            print(f"  Report saved:   {path}")
        return 0 if report["passed"] else 1

    print("End-to-end Genie evaluation is pending Gate 2.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
