"""Regression coverage for comparable and secret-free Gate 2.10 reports."""

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "evals"))
from retrieval_eval import Mcp, metrics, rank_hit  # noqa: E402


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
