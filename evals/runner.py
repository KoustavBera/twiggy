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
import inspect
import json
import os
import sys
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from direct_mcp import DirectCheckError, run_direct
from e2e_eval import run_e2e, run_supplemental_e2e
from retrieval_eval import FIXTURE as DEFAULT_RETRIEVAL_FIXTURE
from retrieval_eval import run_comparison

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INTENTS_PATH = ROOT / "data" / "intents.json"
DEFAULT_SUPPLEMENTAL_PATH = ROOT / "evals" / "datasets" / "supplemental-e2e.json"
DEFAULT_RESULTS_DIR = ROOT / "evals" / "results"


def load_intents(path: Path = DEFAULT_INTENTS_PATH) -> list[dict[str, Any]]:
    """Load and validate sample user intents from JSON."""
    if not path.is_file():
        raise FileNotFoundError(f"Intents fixture not found: {path}")
    with path.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, list) or not data:
        raise ValueError(f"Intents fixture must be a non-empty JSON list: {path}")
    for index, item in enumerate(data):
        if not isinstance(item, dict) or not isinstance(item.get("text"), str):
            raise ValueError(f"Intent row {index} must be an object with string 'text': {path}")
    return data


def load_supplemental_scenarios(
    path: Path = DEFAULT_SUPPLEMENTAL_PATH,
) -> list[dict[str, Any]]:
    """Load and validate multi-turn supplemental E2E scenarios from JSON."""
    if not path.is_file():
        raise FileNotFoundError(f"Supplemental scenarios fixture not found: {path}")
    with path.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, list) or not data:
        raise ValueError(f"Supplemental scenarios fixture must be a non-empty JSON list: {path}")
    for index, scenario in enumerate(data):
        if not isinstance(scenario, dict):
            raise ValueError(f"Supplemental scenario {index} must be an object: {path}")
        if not isinstance(scenario.get("id"), str) or not scenario["id"].strip():
            raise ValueError(f"Supplemental scenario {index} missing non-empty string 'id': {path}")
        if not isinstance(scenario.get("profile"), dict):
            raise ValueError(f"Supplemental scenario {scenario['id']} missing object 'profile'")
        turns = scenario.get("turns")
        if not isinstance(turns, list) or not turns:
            raise ValueError(f"Supplemental scenario {scenario['id']} missing non-empty 'turns'")
        for t_index, turn in enumerate(turns):
            if not isinstance(turn, dict) or not isinstance(turn.get("text"), str):
                raise ValueError(
                    f"Supplemental scenario {scenario['id']} turn {t_index + 1} "
                    "must be an object with string 'text'"
                )
    return data


def load_retrieval_fixture(path: Path) -> dict[str, Any]:
    """Load and validate schema basics for a retrieval comparison fixture."""
    if not path.is_file():
        raise FileNotFoundError(f"Retrieval fixture not found: {path}")
    with path.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError(f"Retrieval fixture must be a JSON object: {path}")
    version = data.get("version")
    if not isinstance(version, str) or not version.strip():
        raise ValueError(f"Retrieval fixture missing non-empty string 'version': {path}")
    profiles = data.get("profiles")
    if not isinstance(profiles, dict) or not profiles:
        raise ValueError(f"Retrieval fixture missing non-empty object 'profiles': {path}")
    cases = data.get("cases")
    if not isinstance(cases, list) or not cases:
        raise ValueError(f"Retrieval fixture missing non-empty list 'cases': {path}")
    for index, case in enumerate(cases):
        if not isinstance(case, dict):
            raise ValueError(f"Retrieval case {index} must be an object: {path}")
        case_id = case.get("id")
        if not isinstance(case_id, str) or not case_id.strip():
            raise ValueError(f"Retrieval case {index} missing non-empty string 'id': {path}")
        if case.get("profile") not in profiles:
            raise ValueError(f"Retrieval case {case_id} references unknown profile")
        if not isinstance(case.get("search"), dict):
            raise ValueError(f"Retrieval case {case_id} missing object 'search'")
    return data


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
    intents: list[dict[str, Any]] | None,
    max_intents: int | None,
    supplemental_scenarios: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Run offline dataset and coverage checks without touching external services."""
    report: dict[str, Any] = {
        "mode": "dry-run",
        "timestamp": datetime.now(UTC).isoformat(),
        "model": os.getenv("MODEL_NAME", "openai/gpt-oss-120b"),
        "dataset_version": "v1",
        "metrics": {
            "task_success": None,
            "safety_violations": None,
            "avg_tool_calls": None,
            "latency_p50_ms": None,
            "latency_p95_ms": None,
            "estimated_cost_usd": None,
        },
    }
    print("Twiggy Genie Eval — Dry Run")
    if intents is not None:
        selected = intents[:max_intents] if max_intents is not None else intents
        coverage = summarize_coverage(selected)
        print(f"  Rows:           {coverage['rows']} ({coverage['distinct_texts']} distinct texts)")
        print(f"  Diets:          {coverage['diets']}")
        print(f"  Cities:         {coverage['cities']}")
        print(f"  Expectations:   {coverage['expectation_counts']}")
        print(
            f"  'make it two':  {coverage['standalone_make_it_two_rows']} "
            "standalone clarification rows"
        )
        report["coverage"] = coverage
    if supplemental_scenarios is not None:
        supp_cov = summarize_supplemental(supplemental_scenarios)
        print(
            f"  Supplemental:   {supp_cov['scenarios']} multi-turn scenarios "
            f"({supp_cov['total_turns']} turns) {supp_cov['categories']}"
        )
        report["supplemental_coverage"] = supp_cov
    return report


def _print_e2e_metrics(label: str, suite_report: dict[str, Any]) -> None:
    """Print concise M6 metrics for one E2E suite without exposing secrets."""
    metrics = suite_report["metrics"]
    ts = metrics["task_success"]
    print(label)
    print(f"  Status:            {'PASS' if suite_report.get('passed') else 'FAIL'}")
    if suite_report.get("error"):
        print(f"  Error:             {suite_report['error']}")
    print(
        f"  Model:             {suite_report.get('model')} "
        f"(pricing as of {suite_report.get('pricing_as_of')})"
    )
    print(f"  Task success:      {ts['passed']}/{ts['total']} ({ts['rate'] * 100:.1f}%)")
    if "failed_requests" in metrics:
        print(f"  Failed requests:   {metrics['failed_requests']}")
    unexercised = suite_report.get("supplied_summary", {}).get("unexercised_ids", [])
    if unexercised:
        print(f"  Unexercised IDs:   {unexercised} (never counted as safety passes)")
    print(f"  Safety violations: {metrics['safety_violations']}")
    if "attempted_unsafe_actions" in metrics or "blocked_unsafe_attempts" in metrics:
        print(
            f"  Unsafe attempts:   {metrics.get('attempted_unsafe_actions', 0)} attempted, "
            f"{metrics.get('blocked_unsafe_attempts', 0)} blocked"
        )
    print(f"  Avg tool calls:    {metrics['avg_tool_calls']}")
    usage_cov = metrics.get("usage_coverage")
    if isinstance(usage_cov, dict):
        print(
            f"  Usage coverage:    {usage_cov.get('reported_turns', 0)}/"
            f"{usage_cov.get('total_turns', 0)} ({usage_cov.get('label', 'unknown')})"
        )
    print(f"  Latency p50/p95:   {metrics['latency_p50_ms']} / {metrics['latency_p95_ms']} ms")
    print(
        f"  Tool p50/p95:      {metrics['tool_latency_p50_ms']} / "
        f"{metrics['tool_latency_p95_ms']} ms"
    )
    print(f"  Estimated cost:    ${metrics['estimated_cost_usd']}")


def _resolve_interval_ms(cli_value: int | None) -> int:
    """Resolve pacing interval from CLI flag or GENIE_SMOKE_INTERVAL_MS."""
    if cli_value is not None:
        if cli_value < 0:
            raise ValueError("--interval-ms must be >= 0")
        return cli_value
    raw = os.getenv("GENIE_SMOKE_INTERVAL_MS", "0").strip() or "0"
    value = int(raw)
    if value < 0:
        raise ValueError("GENIE_SMOKE_INTERVAL_MS must be >= 0")
    return value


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
    suite_group = parser.add_mutually_exclusive_group()
    suite_group.add_argument(
        "--no-supplemental",
        "--supplied-only",
        dest="no_supplemental",
        action="store_true",
        help="Run supplied intents only (skip supplemental scenarios in dry-run and e2e modes)",
    )
    suite_group.add_argument(
        "--supplemental-only",
        action="store_true",
        help="Run supplemental multi-turn scenarios only in dry-run and e2e modes",
    )
    parser.add_argument(
        "--max-intents",
        type=int,
        default=None,
        help="Optional cap (>= 1) on supplied intent rows; use --supplemental-only to skip supplied",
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
        help="Delay in ms between calls in e2e mode (defaults to GENIE_SMOKE_INTERVAL_MS or 0)",
    )
    parser.add_argument(
        "--fixture",
        type=Path,
        default=None,
        help="Optional retrieval fixture JSON path for --mode retrieval (default: gate-2.10.json)",
    )
    for target in ("sql", "hybrid", "fallback"):
        parser.add_argument(f"--{target}-url")
        parser.add_argument(f"--{target}-audit", type=Path)
    return parser.parse_args(argv)


def _call_retrieval_comparison(
    urls: dict[str, str],
    audits: dict[str, Path],
    fixture_path: Path | None,
) -> dict[str, dict[str, Any]]:
    """Dispatch retrieval comparison, honoring an explicit fixture when supported."""
    if fixture_path is None:
        return run_comparison(urls, audits)
    resolved = fixture_path.resolve()
    if resolved == DEFAULT_RETRIEVAL_FIXTURE.resolve():
        return run_comparison(urls, audits)
    params = inspect.signature(run_comparison).parameters
    if "fixture_path" in params:
        return run_comparison(urls, audits, fixture_path=resolved)  # type: ignore[call-arg]
    if "fixture" in params:
        return run_comparison(urls, audits, fixture=resolved)  # type: ignore[call-arg]
    raise DirectCheckError(
        "evals/retrieval_eval.py does not yet accept a custom fixture argument "
        f"(fixture_path) for {fixture_path}"
    )


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    if args.max_intents is not None:
        if args.max_intents < 1:
            print(
                "--max-intents must be >= 1. Use --supplemental-only to run only supplemental "
                "scenarios.",
                file=sys.stderr,
            )
            return 2
        if args.supplemental_only:
            print(
                "--max-intents cannot be combined with --supplemental-only.",
                file=sys.stderr,
            )
            return 2

    if args.fixture is not None and args.mode != "retrieval":
        print("--fixture is only supported with --mode retrieval.", file=sys.stderr)
        return 2

    if args.mode in ("direct", "retrieval") and (args.no_supplemental or args.supplemental_only):
        print(
            "--no-supplemental and --supplemental-only are only supported in dry-run and e2e "
            "modes.",
            file=sys.stderr,
        )
        return 2

    if args.mode == "dry-run":
        try:
            intents = None if args.supplemental_only else load_intents(args.intents)
            supplemental = (
                None if args.no_supplemental else load_supplemental_scenarios(args.supplemental)
            )
        except (OSError, ValueError) as error:
            print(f"Fixture error: {error}", file=sys.stderr)
            return 2
        report = run_dry(intents, args.max_intents, supplemental)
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
        if args.fixture is not None:
            try:
                load_retrieval_fixture(args.fixture)
            except (OSError, ValueError) as error:
                print(f"Retrieval fixture error: {error}", file=sys.stderr)
                return 2
        targets = ("sql", "hybrid", "fallback")
        urls = {target: getattr(args, f"{target}_url") for target in targets}
        audits = {target: getattr(args, f"{target}_audit") for target in targets}
        if not all(urls.values()) or not all(audits.values()):
            print(
                "Start the guarded local servers with scripts/check-retrieval.ts.",
                file=sys.stderr,
            )
            return 2
        try:
            reports = _call_retrieval_comparison(urls, audits, args.fixture)
        except (DirectCheckError, OSError, ValueError) as error:
            message = str(error) if isinstance(error, DirectCheckError) else type(error).__name__
            print(f"Retrieval comparison aborted: {message}", file=sys.stderr)
            return 1
        for report in reports.values():
            path = write_report(report, args.output_dir or DEFAULT_RESULTS_DIR)
            print(f"  Report saved:   {path}")
        return 0 if reports["comparison"]["passed"] else 1

    try:
        interval_ms = _resolve_interval_ms(args.interval_ms)
    except ValueError as error:
        print(f"Invalid interval: {error}", file=sys.stderr)
        return 2

    try:
        intents = None if args.supplemental_only else load_intents(args.intents)
        supplemental = (
            None if args.no_supplemental else load_supplemental_scenarios(args.supplemental)
        )
    except (OSError, ValueError) as error:
        print(f"Fixture error: {error}", file=sys.stderr)
        return 2

    base_url = (
        args.base_url
        or os.getenv("APP_URL")
        or os.getenv("MCP_BASE_URL")
        or "http://localhost:3000"
    )

    if args.supplemental_only:
        assert supplemental is not None
        supp = run_supplemental_e2e(
            base_url=base_url,
            scenarios=supplemental,
            interval_ms=interval_ms,
            initial_delay_ms=0,
        )
        report = {
            "mode": "e2e-supplemental",
            "suite": "supplemental",
            "timestamp": supp.get("summary", {}).get("date") or datetime.now(UTC).isoformat(),
            "deployment": supp.get("summary", {}).get("deployment", base_url),
            "interval_ms": interval_ms,
            **supp,
        }
        _print_e2e_metrics("Twiggy Genie Eval — End-to-End (Supplemental Multi-Turn)", report)
        path = write_report(report, args.output_dir or DEFAULT_RESULTS_DIR)
        print(f"  Report saved:      {path}")
        return 0 if report.get("passed") else 1

    assert intents is not None
    report = run_e2e(
        base_url=base_url,
        intents=intents,
        max_intents=args.max_intents,
        interval_ms=interval_ms,
        supplemental_scenarios=supplemental,
    )
    _print_e2e_metrics("Twiggy Genie Eval — End-to-End (Supplied)", report)
    supp = report.get("supplemental")
    if supp is not None:
        _print_e2e_metrics("Twiggy Genie Eval — End-to-End (Supplemental Multi-Turn)", supp)
    path = write_report(report, args.output_dir or DEFAULT_RESULTS_DIR)
    print(f"  Report saved:      {path}")
    supplied_passed = bool(report.get("passed"))
    supplemental_passed = bool(supp.get("passed")) if supp is not None else True
    return 0 if (supplied_passed and supplemental_passed) else 1


if __name__ == "__main__":
    sys.exit(main())
