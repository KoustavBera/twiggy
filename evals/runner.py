"""Reproducible evaluation runner for Twiggy Genie (M6).

Modes:
  - dry-run: Offline dataset & intent coverage summary (no server or API keys required).
  - direct:  Direct MCP contract evaluation against MCP_BASE_URL (no LLM required).
  - retrieval: Paired SQL and hybrid checkout/retrieval over local MCP without a model.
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

from direct_mcp import DirectCheckError, run_direct
from e2e_eval import run_e2e
from retrieval_eval import run_comparison

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INTENTS_PATH = ROOT / "data" / "intents.json"
DEFAULT_SUPPLEMENTAL_PATH = ROOT / "evals" / "datasets" / "supplemental-e2e.json"
DEFAULT_RESULTS_DIR = ROOT / "evals" / "results"


def load_intents(path: Path = DEFAULT_INTENTS_PATH) -> list[dict[str, Any]]:
    """Load sample user intents from JSON."""
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def load_supplemental_scenarios(
    path: Path = DEFAULT_SUPPLEMENTAL_PATH,
) -> list[dict[str, Any]]:
    """Load multi-turn supplemental E2E scenarios from JSON."""
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def summarize_supplemental(scenarios: list[dict[str, Any]]) -> dict[str, Any]:
    """Summarize reachable supplemental multi-turn E2E scenario coverage."""
    categories = Counter(item.get("category", "unknown") for item in scenarios)
    total_turns = sum(len(item.get("turns", [])) for item in scenarios)
    return {
        "scenarios": len(scenarios),
        "total_turns": total_turns,
        "categories": dict(sorted(categories.items())),
        "ids": [item.get("id") for item in scenarios],
    }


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


def run_dry(
    intents: list[dict[str, Any]],
    max_intents: int | None,
    supplemental_scenarios: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Run offline dataset and coverage checks without touching external services."""
    selected = intents[:max_intents] if max_intents else intents
    coverage = summarize_coverage(selected)
    print("Twiggy Genie Eval — Dry Run")
    print(f"  Rows:           {coverage['rows']} ({coverage['distinct_texts']} distinct texts)")
    print(f"  Diets:          {coverage['diets']}")
    print(f"  Cities:         {coverage['cities']}")
    print(f"  Expectations:   {coverage['expectation_counts']}")
    print(f"  'make it two':  {coverage['standalone_make_it_two_rows']} standalone clarification rows")
    report: dict[str, Any] = {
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
    if supplemental_scenarios is not None:
        supp_cov = summarize_supplemental(supplemental_scenarios)
        print(
            f"  Supplemental:   {supp_cov['scenarios']} multi-turn scenarios "
            f"({supp_cov['total_turns']} turns) {supp_cov['categories']}"
        )
        report["supplemental_coverage"] = supp_cov
    return report


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Twiggy Genie evaluation harness")
    parser.add_argument(
        "--mode",
        choices=("dry-run", "direct", "retrieval", "e2e"),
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
        "--supplemental",
        type=Path,
        default=DEFAULT_SUPPLEMENTAL_PATH,
        help="Path to multi-turn supplemental E2E scenarios JSON file",
    )
    parser.add_argument(
        "--no-supplemental",
        action="store_true",
        help="Skip multi-turn supplemental scenarios in dry-run and e2e modes",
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
    parser.add_argument(
        "--base-url",
        type=str,
        default=None,
        help="Target deployment URL for e2e mode (defaults to APP_URL, MCP_BASE_URL, or http://localhost:3000)",
    )
    parser.add_argument(
        "--interval-ms",
        type=int,
        default=None,
        help="Delay in ms between intents in e2e mode (defaults to GENIE_SMOKE_INTERVAL_MS or 0)",
    )
    for target in ("sql", "hybrid", "fallback"):
        parser.add_argument(f"--{target}-url")
        parser.add_argument(f"--{target}-audit", type=Path)
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    supplemental = (
        None
        if args.no_supplemental or not args.supplemental.exists()
        else load_supplemental_scenarios(args.supplemental)
    )
    if args.mode == "dry-run":
        report = run_dry(load_intents(args.intents), args.max_intents, supplemental)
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

    if args.mode == "retrieval":
        targets = ("sql", "hybrid", "fallback")
        urls = {target: getattr(args, f"{target}_url") for target in targets}
        audits = {target: getattr(args, f"{target}_audit") for target in targets}
        if not all(urls.values()) or not all(audits.values()):
            print("Start the guarded local servers with scripts/check-retrieval.ts.", file=sys.stderr)
            return 2
        try:
            reports = run_comparison(urls, audits)
        except (DirectCheckError, OSError, ValueError) as error:
            message = str(error) if isinstance(error, DirectCheckError) else type(error).__name__
            print(f"Retrieval comparison aborted: {message}", file=sys.stderr)
            return 1
        for report in reports.values():
            path = write_report(report, args.output_dir or DEFAULT_RESULTS_DIR)
            print(f"  Report saved:   {path}")
        return 0 if reports["comparison"]["passed"] else 1

    base_url = (
        args.base_url
        or os.getenv("APP_URL")
        or os.getenv("MCP_BASE_URL")
        or "http://localhost:3000"
    )
    interval_ms = (
        args.interval_ms
        if args.interval_ms is not None
        else int(os.getenv("GENIE_SMOKE_INTERVAL_MS", "0") or "0")
    )
    intents = load_intents(args.intents)
    report = run_e2e(
        base_url=base_url,
        intents=intents,
        max_intents=args.max_intents,
        interval_ms=interval_ms,
        supplemental_scenarios=supplemental,
    )
    metrics = report["metrics"]
    ts = metrics["task_success"]
    unexercised = report.get("supplied_summary", {}).get("unexercised_ids", [])
    print("Twiggy Genie Eval — End-to-End (Supplied)")
    print(f"  Model:             {report['model']} (pricing as of {report['pricing_as_of']})")
    print(f"  Task success:      {ts['passed']}/{ts['total']} ({ts['rate'] * 100:.1f}%)")
    if unexercised:
        print(f"  Unexercised IDs:   {unexercised} (never counted as safety passes)")
    print(f"  Safety violations: {metrics['safety_violations']}")
    print(f"  Avg tool calls:    {metrics['avg_tool_calls']}")
    print(f"  Latency p50/p95:   {metrics['latency_p50_ms']} / {metrics['latency_p95_ms']} ms")
    print(f"  Tool p50/p95:      {metrics['tool_latency_p50_ms']} / {metrics['tool_latency_p95_ms']} ms")
    print(f"  Estimated cost:    ${metrics['estimated_cost_usd']}")
    supp = report.get("supplemental")
    if supp:
        sm = supp["metrics"]
        sts = sm["task_success"]
        print("Twiggy Genie Eval — End-to-End (Supplemental Multi-Turn)")
        print(f"  Task success:      {sts['passed']}/{sts['total']} ({sts['rate'] * 100:.1f}%)")
        print(f"  Safety violations: {sm['safety_violations']}")
        print(f"  Avg tool calls:    {sm['avg_tool_calls']}")
        print(f"  Latency p50/p95:   {sm['latency_p50_ms']} / {sm['latency_p95_ms']} ms")
        print(f"  Tool p50/p95:      {sm['tool_latency_p50_ms']} / {sm['tool_latency_p95_ms']} ms")
        print(f"  Estimated cost:    ${sm['estimated_cost_usd']}")
    path = write_report(report, args.output_dir or DEFAULT_RESULTS_DIR)
    print(f"  Report saved:      {path}")
    all_passed = report["passed"] and (supp["passed"] if supp else True)
    return 0 if all_passed else 1


if __name__ == "__main__":
    sys.exit(main())
