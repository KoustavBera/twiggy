"""Offline contract checks for the bundled v1 dataset and eval runner."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "evals"))

import runner  # noqa: E402
import validate_data  # noqa: E402


class TestDatasetContract(unittest.TestCase):
    def test_dataset_counts_and_anomalies(self) -> None:
        stats = validate_data.validate_dataset()
        self.assertEqual(stats["restaurants"], 120)
        self.assertEqual(stats["dishes"], 3000)
        self.assertEqual(stats["intents"], 40)
        self.assertEqual(stats["distinct_intent_texts"], 13)
        self.assertEqual(stats["spice_zero_dishes"], 430)
        self.assertEqual(stats["closed_restaurants"], 9)
        self.assertEqual(len(stats["cities"]), 6)

    def test_eval_dry_run_coverage(self) -> None:
        intents = runner.load_intents()
        report = runner.run_dry(intents, max_intents=None)
        self.assertEqual(report["mode"], "dry-run")
        self.assertEqual(report["coverage"]["rows"], 40)
        self.assertEqual(report["coverage"]["distinct_texts"], 13)
        self.assertEqual(report["coverage"]["standalone_make_it_two_rows"], 5)


if __name__ == "__main__":
    unittest.main()
