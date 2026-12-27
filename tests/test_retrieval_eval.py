"""Regression coverage for comparable and secret-free Gate 2.10 and Gate 4.7 reports."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "evals"))
from direct_mcp import DirectCheckError  # noqa: E402
from retrieval_eval import (  # noqa: E402
    FIXTURE,
    ROOT,
    Catalogue,
    Mcp,
    _can_reuse_readonly_session,
    build_release_targets,
    main,
    metrics,
    rank_hit,
    run_case,
    summarize_retrieval,
    validate_fixture,
)

PHASE2_PROBES = {
    "soft steamed breakfast",
    "savory semolina porridge",
    "crisp crepe",
    "fried lentil doughnut",
    "potato filled rice crepe",
    "steamed rice cakes with lentil soup",
    "large portion",
    "regular serving",
    "very hot",
    "hearty dosa",
    "dairy product",
    "comforting",
}
HELDOUT_FIXTURE = ROOT / "evals/datasets/gate-4-heldout.json"


class RetrievalEvalTest(unittest.TestCase):
    def test_failed_tasks_stay_in_denominator(self):
        rows = [
            {"passed": True, "safety": [], "task_ms": 100, "calls": [{"ms": 30}]},
            {"passed": False, "safety": ["closed"], "task_ms": 600, "calls": [{"ms": 350}]},
            {"passed": False, "safety": [], "task_ms": 700, "calls": []},
        ]
        summary = metrics(rows)
        self.assertEqual(summary["task_success"], {"passed": 1, "attempted": 3, "rate": 1 / 3})
        self.assertEqual(summary["safety_violations"], 1)
        self.assertEqual(summary["avg_tool_calls"], 2 / 3)
        self.assertEqual(summary["latency"]["task_ms"]["p95"], 700)
        self.assertIsNone(summary["latency"]["conversation_ms"])

    def test_missing_expected_dish_is_not_a_relevance_pass(self):
        self.assertFalse(rank_hit(["D0001", "D0002", "D0003", "D0004"], ["D0004"]))
        self.assertTrue(rank_hit(["D0001"], ["D0001", "D0002"]))
        self.assertIsNone(rank_hit([], None))

    def test_call_samples_exclude_arguments_and_confirmation_values(self):
        client = Mcp.__new__(Mcp)
        client.calls = []
        with patch.object(client, "rpc", return_value=(
            {"structuredContent": {"confirmation_id": "fixture-secret"}}, 20, 250
        )):
            result = client.call("preview_order", {"ignored_fixture": "fixture-argument"})
        self.assertEqual(result["confirmation_id"], "fixture-secret")
        self.assertEqual(client.calls, [{
            "tool": "preview_order", "ms": 20, "bytes": 250, "is_error": False,
        }])

    def test_failed_catalogue_availability_is_not_a_safety_metric(self):
        self.assertIsNone(rank_hit([], None))
        result = metrics([{"passed": True, "safety": [], "task_ms": 100, "calls": []}])
        self.assertEqual(result["blocked_unsafe_attempts"], 0)

    def test_gate_210_fixture_remains_valid_by_default(self):
        summary = validate_fixture(FIXTURE)
        self.assertTrue(summary["valid"])
        self.assertEqual(summary["version"], "gate-2.10-direct-v1")
        self.assertEqual(summary["fallback_probe_id"], "mixed-dosa")
        self.assertEqual(summary["total_cases"], 8)

    def test_gate_4_heldout_fixture_meets_count_and_exclusion_rules(self):
        summary = validate_fixture(HELDOUT_FIXTURE)
        self.assertTrue(summary["valid"])
        self.assertEqual(summary["version"], "gate-4-heldout-v1")
        self.assertGreaterEqual(summary["distinct_answerable_semantic_queries"], 30)
        self.assertEqual(summary["warnings"], [])
        self.assertEqual(summary["estimated_embedding_calls"]["exact_and_filter_only"], 0)
        self.assertEqual(summary["estimated_temp_accounts"]["total"], 21)
        self.assertEqual(summary["estimated_temp_accounts"]["without_readonly_reuse"], 99)
        self.assertEqual(
            summary["by_control_group"],
            {
                "exact": 4,
                "filter-only": 3,
                "heldout_semantic": 34,
                "impossible": 4,
                "mixed": 4,
            },
        )
        suite = json.loads(HELDOUT_FIXTURE.read_text(encoding="utf-8"))
        for case in suite["cases"]:
            pref = case["search"].get("preference", "").strip().lower()
            self.assertNotIn(pref, PHASE2_PROBES)
            self.assertNotIn("relevant", case["search"])

    def test_validate_fixture_rejects_leaked_labels_bad_probe_and_ineligible_dish(self):
        base = {
            "version": "bad-v1",
            "profiles": {
                "blr": {"city": "Bengaluru", "diet": "veg", "allergens": ["peanut"], "budget": 500}
            },
            "cases": [],
        }
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.json"

            # Leaked label key inside search
            data = {**base, "cases": [{
                "id": "leak", "profile": "blr", "route": "semantic",
                "search": {"preference": "warm lentil stew", "relevant": ["D0001"]},
                "fallback_probe": True,
            }]}
            bad.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(DirectCheckError, "leaked"):
                validate_fixture(bad)

            # Missing fallback_probe
            data = {**base, "cases": [{
                "id": "no-probe", "profile": "blr", "route": "semantic",
                "search": {"preference": "warm lentil stew"},
            }]}
            bad.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(DirectCheckError, "exactly one fallback_probe"):
                validate_fixture(bad)

            # Fallback probe on empty case
            data = {**base, "cases": [{
                "id": "empty-probe", "profile": "blr", "route": "semantic",
                "search": {"preference": "warm lentil stew", "max_total": 1},
                "expect_empty": True, "fallback_probe": True,
            }]}
            bad.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(DirectCheckError, "non-empty semantic or mixed"):
                validate_fixture(bad)

            # Ineligible relevant dish (D0010 contains peanut; profile excludes peanut)
            data = {**base, "cases": [{
                "id": "bad-label", "profile": "blr", "route": "semantic",
                "search": {"preference": "tangy lemon rice"},
                "relevant": ["D0010"],
                "fallback_probe": True,
            }]}
            bad.write_text(json.dumps(data), encoding="utf-8")
            with self.assertRaisesRegex(DirectCheckError, "ineligible"):
                validate_fixture(bad)

    def test_summarize_retrieval_separates_semantic_impossible_and_exact_embeds(self):
        rows = [
            {
                "route": "semantic",
                "expect_empty": False,
                "availability_only": False,
                "passed": True,
                "relevance_hit": True,
                "calls": [{
                    "tool": "search_restaurants",
                    "retrieval": {"route": "semantic", "source": "hybrid", "cache": "miss", "embedding_calls": 1},
                    "estimated_embedding_input_tokens": 100,
                }],
            },
            {
                "route": "semantic",
                "expect_empty": True,
                "availability_only": True,
                "passed": True,
                "relevance_hit": None,
                "calls": [{
                    "tool": "search_restaurants",
                    "retrieval": {"route": "semantic", "source": "sql", "cache": "miss", "embedding_calls": 1},
                    "estimated_embedding_input_tokens": 50,
                }],
            },
            {
                "route": "exact",
                "expect_empty": False,
                "availability_only": False,
                "passed": True,
                "relevance_hit": True,
                "calls": [{
                    "tool": "search_restaurants",
                    "retrieval": {"route": "exact", "source": "sql", "embedding_calls": 0},
                }],
            },
        ]
        summary = summarize_retrieval(rows)
        self.assertEqual(summary["exact_filter_only_embedding_calls"], 0)
        self.assertEqual(
            summary["top_three_hits_answerable_semantic"],
            {"hits": 1, "labeled_attempts": 1, "rate": 1.0},
        )
        self.assertEqual(summary["impossible_requests"], {"attempted": 1, "passed": 1})
        self.assertGreater(summary["embedding_cost"]["cost_per_success_usd_paid"], 0)

    def test_release_targets_mark_zero_baseline_and_missing_ratios_unavailable(self):
        sql_report = {
            "metrics": {
                "task_success": {"rate": 0.5},
                "safety_violations": 0,
                "latency": {"task_ms": {"p95": 100}, "tool_http_ms": None},
            },
            "retrieval": {
                "top_three_hits_answerable_semantic": {"rate": 0.2},
                "embedding_cost": {"cost_per_success_usd_paid": 0.0},
                "exact_filter_only_embedding_calls": 0,
            },
        }
        hybrid_report = {
            "metrics": {
                "task_success": {"rate": 0.9},
                "safety_violations": 0,
                "latency": {"task_ms": {"p95": 105}, "tool_http_ms": {"p95": 40}},
            },
            "retrieval": {
                "top_three_hits_answerable_semantic": {"rate": 0.8},
                "embedding_cost": {"cost_per_success_usd_paid": 0.00001},
                "exact_filter_only_embedding_calls": 0,
            },
        }
        targets = build_release_targets(
            sql_report, hybrid_report, {"distinct_answerable_semantic_queries": 34}
        )
        self.assertEqual(targets["semantic_top3_gain_pp"], 60.0)
        self.assertTrue(targets["semantic_top3_target_met"])
        self.assertEqual(targets["task_p95_latency_growth_pct"], 5.0)
        self.assertTrue(targets["task_p95_within_10pct"])
        self.assertEqual(targets["tool_p95_latency_growth_pct"], "unavailable")
        self.assertIsNone(targets["tool_p95_within_10pct"])
        self.assertEqual(targets["cost_per_success_growth_pct"], "unavailable")
        self.assertIn("not_run_sql_vs_hybrid_only", targets["experimental_variants"])

    def test_empty_semantic_case_accepts_sql_source_in_hybrid_mode(self):
        cat = Catalogue()
        profile = {"city": "Bengaluru", "diet": "veg", "allergens": ["peanut"], "budget": 500}
        case = {
            "id": "imp-sem",
            "profile": "blr",
            "route": "semantic",
            "control_group": "impossible",
            "search": {"preference": "warm lentil stew", "max_total": 1},
            "expect_empty": True,
            "availability_only": True,
        }

        class FakeUsers:
            def provision(self, origin, prof):
                return "tok"

        def fake_rpc(self, method, params):
            if method == "initialize":
                return ({"protocolVersion": "2025-03-26"}, 5, 100)
            return ({
                "structuredContent": {"restaurants": []},
                "_meta": {"twiggy/retrieval": {
                    "route": "semantic", "source": "sql", "cache": "miss", "embedding_calls": 1,
                }},
            }, 25, 150)

        with patch.object(Mcp, "rpc", fake_rpc), patch(
            "retrieval_eval.post_json", return_value=(202, None, 1, 0)
        ):
            row = run_case("http://127.0.0.1:3112", "hybrid", case, profile, cat, FakeUsers(), 1)
        self.assertTrue(row["passed"], row)
        self.assertEqual(row["control_group"], "impossible")
        self.assertTrue(row["expect_empty"])

    def test_cli_validate_only_exits_cleanly_or_fails_missing(self):
        self.assertEqual(main(["--validate", str(HELDOUT_FIXTURE)]), 0)
        self.assertEqual(main(["--validate", str(ROOT / "evals/datasets/does-not-exist.json")]), 1)

    def test_readonly_session_reuse_policy_and_call_isolation(self):
        self.assertTrue(_can_reuse_readonly_session("sql", {"id": "a"}))
        self.assertTrue(_can_reuse_readonly_session("hybrid", {"id": "a"}))
        self.assertFalse(_can_reuse_readonly_session("fallback", {"id": "a"}))
        self.assertFalse(_can_reuse_readonly_session("sql", {"id": "a", "checkout": "approve"}))
        self.assertFalse(_can_reuse_readonly_session("hybrid", {"id": "a", "repetitions": 2}))

        cat = Catalogue()
        profile = {"city": "Bengaluru", "diet": "veg", "allergens": ["peanut"], "budget": 500}
        case = {
            "id": "imp-sem",
            "profile": "blr",
            "route": "semantic",
            "control_group": "impossible",
            "search": {"preference": "warm lentil stew", "max_total": 1},
            "expect_empty": True,
            "availability_only": True,
        }
        client = Mcp.__new__(Mcp)
        client.calls = [{"tool": "stale_previous_call"}]
        client.request_id = 0

        def fake_rpc(self, method, params):
            return ({
                "structuredContent": {"restaurants": []},
                "_meta": {"twiggy/retrieval": {
                    "route": "semantic", "source": "sql", "cache": "miss", "embedding_calls": 1,
                }},
            }, 15, 120)

        with patch.object(Mcp, "rpc", fake_rpc):
            row = run_case(
                "http://127.0.0.1:3112", "hybrid", case, profile, cat, None, 1, client=client,  # type: ignore[arg-type]
            )
        self.assertTrue(row["passed"])
        self.assertEqual(len(row["calls"]), 1)
        self.assertEqual(row["calls"][0]["tool"], "search_restaurants")
