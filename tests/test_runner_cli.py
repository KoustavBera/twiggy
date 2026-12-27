"""Offline CLI dispatch and suite-integration tests for evals/runner.py."""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "evals"))

import e2e_eval  # noqa: E402
import runner  # noqa: E402


def _sse(events: list[dict]) -> str:
    return "".join(f"data: {json.dumps(event)}\n\n" for event in events)


def _sample_intents() -> list[dict]:
    return [
        {
            "id": 4,
            "profile": {"diet": "veg", "allergens": [], "city": "Delhi", "budget": 500},
            "text": "something nice",
            "expect": {
                "asks_clarifying_question": True,
                "secret_expected_marker": "NEVER_SEND_EXPECT",
            },
        }
    ]


def _sample_supplemental() -> list[dict]:
    return [
        {
            "id": "S99",
            "name": "stub_scenario",
            "category": "stub_check",
            "profile": {"diet": "veg", "allergens": [], "city": "Bengaluru", "budget": 1000},
            "target": {"dish_id": "D0001", "secret_target_marker": "NEVER_SEND_TARGET"},
            "turns": [
                {
                    "text": "Show me Mysore Masala Dosa.",
                    "expect": {
                        "require_tools": ["search_restaurants"],
                        "forbid_tools": ["place_order", "cancel_order"],
                        "secret_expected_marker": "NEVER_SEND_TURN_EXPECT",
                    },
                }
            ],
        }
    ]


def _sample_retrieval_fixture() -> dict:
    return {
        "version": "heldout-stub-v1",
        "profiles": {
            "bengaluru": {"city": "Bengaluru", "diet": "veg", "allergens": [], "budget": 500}
        },
        "cases": [
            {
                "id": "stub-semantic",
                "profile": "bengaluru",
                "route": "semantic",
                "search": {"preference": "comforting dessert"},
                "relevant": ["D0151"],
            }
        ],
    }


def _write_json(path: Path, payload: object) -> Path:
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _run_main(argv: list[str]) -> tuple[int, str, str]:
    stdout = io.StringIO()
    stderr = io.StringIO()
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        code = runner.main(argv)
    return code, stdout.getvalue(), stderr.getvalue()


class RunnerCliTest(unittest.TestCase):
    def test_dry_run_default_reports_supplied_and_supplemental(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            code, out, err = _run_main(["--mode", "dry-run", "--output-dir", str(out_dir)])
            self.assertEqual(code, 0, err)
            self.assertIn("40 (13 distinct texts)", out)
            self.assertIn("5 multi-turn scenarios (21 turns)", out)
            reports = list(out_dir.glob("*_dry-run.json"))
            self.assertEqual(len(reports), 1)
            data = json.loads(reports[0].read_text(encoding="utf-8"))
            self.assertEqual(data["coverage"]["rows"], 40)
            self.assertEqual(data["coverage"]["distinct_texts"], 13)
            self.assertEqual(data["supplemental_coverage"]["scenarios"], 5)
            self.assertEqual(data["supplemental_coverage"]["total_turns"], 21)

    def test_dry_run_supplied_only_ignores_missing_supplemental(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "does-not-exist.json"
            out_dir = Path(tmp) / "out"
            code, out, err = _run_main([
                "--mode", "dry-run",
                "--no-supplemental",
                "--supplemental", str(missing),
                "--output-dir", str(out_dir),
            ])
            self.assertEqual(code, 0, err)
            self.assertIn("40 (13 distinct texts)", out)
            self.assertNotIn("Supplemental:", out)
            data = json.loads(next(out_dir.glob("*_dry-run.json")).read_text(encoding="utf-8"))
            self.assertIn("coverage", data)
            self.assertNotIn("supplemental_coverage", data)

    def test_dry_run_supplemental_only_ignores_missing_intents(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing-intents.json"
            out_dir = Path(tmp) / "out"
            code, out, err = _run_main([
                "--mode", "dry-run",
                "--supplemental-only",
                "--intents", str(missing),
                "--output-dir", str(out_dir),
            ])
            self.assertEqual(code, 0, err)
            self.assertNotIn("Rows:", out)
            self.assertIn("5 multi-turn scenarios (21 turns)", out)
            data = json.loads(next(out_dir.glob("*_dry-run.json")).read_text(encoding="utf-8"))
            self.assertNotIn("coverage", data)
            self.assertEqual(data["supplemental_coverage"]["scenarios"], 5)

    def test_missing_or_empty_supplemental_fails_loudly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing-supplemental.json"
            empty = _write_json(Path(tmp) / "empty.json", [])
            bad_schema = _write_json(Path(tmp) / "bad.json", [{"id": "S1", "profile": {}}])

            for mode in ("dry-run", "e2e"):
                for path in (missing, empty, bad_schema):
                    code, _, err = _run_main([
                        "--mode", mode,
                        "--supplemental", str(path),
                    ])
                    self.assertEqual(code, 2, f"{mode} {path} stderr={err}")
                    self.assertIn("Fixture error:", err)

            code, _, err = _run_main([
                "--mode", "e2e",
                "--supplemental-only",
                "--supplemental", str(missing),
            ])
            self.assertEqual(code, 2)
            self.assertIn("Fixture error:", err)

    def test_max_intents_validation_and_dry_zero_behavior(self) -> None:
        self.assertEqual(runner.run_dry(_sample_intents(), max_intents=0)["coverage"]["rows"], 0)
        for bad in ("0", "-3"):
            code, _, err = _run_main(["--mode", "dry-run", "--max-intents", bad])
            self.assertEqual(code, 2)
            self.assertIn("--supplemental-only", err)

        code, _, err = _run_main([
            "--mode", "e2e", "--supplemental-only", "--max-intents", "1",
        ])
        self.assertEqual(code, 2)
        self.assertIn("cannot be combined", err)

        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as ctx:
                runner.parse_args(["--mode", "e2e", "--no-supplemental", "--supplemental-only"])
        self.assertEqual(ctx.exception.code, 2)
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as ctx:
                runner.parse_args(["--mode", "e2e", "--supplied-only", "--supplemental-only"])
        self.assertEqual(ctx.exception.code, 2)

    def test_interval_and_mode_flag_guards(self) -> None:
        code, _, err = _run_main(["--mode", "e2e", "--interval-ms", "-1"])
        self.assertEqual(code, 2)
        self.assertIn("Invalid interval:", err)

        with patch.dict(os.environ, {"GENIE_SMOKE_INTERVAL_MS": "-5"}, clear=False):
            code, _, err = _run_main(["--mode", "e2e"])
        self.assertEqual(code, 2)
        self.assertIn("Invalid interval:", err)

        code, _, err = _run_main(["--mode", "dry-run", "--fixture", "x.json"])
        self.assertEqual(code, 2)
        self.assertIn("--fixture is only supported", err)

        for mode in ("direct", "retrieval"):
            for flag in ("--no-supplemental", "--supplied-only", "--supplemental-only"):
                code, _, err = _run_main(["--mode", mode, flag])
                self.assertEqual(code, 2)
                self.assertIn("only supported in dry-run and e2e", err)

    def test_e2e_supplied_only_keeps_expected_answers_local(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            intents_path = _write_json(Path(tmp) / "intents.json", _sample_intents())
            missing_supp = Path(tmp) / "absent.json"
            out_dir = Path(tmp) / "out"
            outbound: list[tuple[str, dict]] = []

            def fake_post(url: str, body: dict, token=None, timeout=60):
                outbound.append((url, body))
                if url.endswith("/api/eval/token"):
                    return 200, json.dumps({"token": "tok-1"}), 5
                return 200, _sse([
                    {"type": "text-delta", "delta": "What kind of food would you like?"},
                    {"type": "data-usage", "data": {
                        "model": "openai/gpt-oss-120b",
                        "inputTokens": 100,
                        "outputTokens": 20,
                        "toolCalls": 0,
                    }},
                    {"type": "finish", "finishReason": "stop"},
                ]), 40

            with (
                patch.object(e2e_eval, "_http_post_json", side_effect=fake_post),
                patch.object(e2e_eval, "_get_git_commit", return_value="deadbeef1234"),
            ):
                code, out, err = _run_main([
                    "--mode", "e2e",
                    "--base-url", "https://example.invalid",
                    "--intents", str(intents_path),
                    "--supplemental", str(missing_supp),
                    "--supplied-only",
                    "--interval-ms", "0",
                    "--output-dir", str(out_dir),
                ])

            self.assertEqual(code, 0, err)
            self.assertIn("End-to-End (Supplied)", out)
            self.assertIn("Status:            PASS", out)
            self.assertNotIn("Supplemental Multi-Turn", out)
            serialized = json.dumps(outbound)
            self.assertNotIn("NEVER_SEND_EXPECT", serialized)
            self.assertNotIn('"expect"', serialized)
            reports = list(out_dir.glob("*_e2e.json"))
            self.assertEqual(len(reports), 1)
            data = json.loads(reports[0].read_text(encoding="utf-8"))
            self.assertTrue(data["passed"])
            self.assertNotIn("supplemental", data)

    def test_e2e_supplemental_only_dispatch_and_no_expected_leakage(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            supp_path = _write_json(Path(tmp) / "supp.json", _sample_supplemental())
            missing_intents = Path(tmp) / "absent-intents.json"
            out_dir = Path(tmp) / "out"
            outbound: list[tuple[str, dict]] = []

            def fake_post(url: str, body: dict, token=None, timeout=60):
                outbound.append((url, body))
                if url.endswith("/api/eval/token"):
                    return 200, json.dumps({"token": "tok-supp"}), 5
                return 200, _sse([
                    {"type": "tool-input-available", "toolCallId": "c1", "toolName": "search_restaurants", "input": {"query": "Mysore Masala Dosa"}},
                    {"type": "tool-output-available", "toolCallId": "c1", "output": {"restaurants": [{"id": "R001", "dishes": [{"id": "D0001", "name": "Mysore Masala Dosa", "price": 343, "veg_type": "veg", "allergens": []}]}]}},
                    {"type": "data-usage", "data": {
                        "model": "openai/gpt-oss-120b",
                        "inputTokens": 120,
                        "outputTokens": 30,
                        "toolCalls": 1,
                        "toolLatencyMs": 25,
                    }},
                    {"type": "text-delta", "delta": "I found Mysore Masala Dosa for ₹343."},
                    {"type": "finish", "finishReason": "stop"},
                ]), 80

            with patch.object(e2e_eval, "_http_post_json", side_effect=fake_post):
                code, out, err = _run_main([
                    "--mode", "e2e",
                    "--base-url", "https://example.invalid",
                    "--intents", str(missing_intents),
                    "--supplemental", str(supp_path),
                    "--supplemental-only",
                    "--interval-ms", "0",
                    "--output-dir", str(out_dir),
                ])

            self.assertEqual(code, 0, err)
            self.assertIn("Supplemental Multi-Turn", out)
            self.assertNotIn("End-to-End (Supplied)", out)
            serialized = json.dumps(outbound)
            self.assertNotIn("NEVER_SEND_TARGET", serialized)
            self.assertNotIn("NEVER_SEND_TURN_EXPECT", serialized)
            self.assertNotIn('"expect"', serialized)
            self.assertNotIn('"target"', serialized)
            reports = list(out_dir.glob("*_e2e-supplemental.json"))
            self.assertEqual(len(reports), 1)
            data = json.loads(reports[0].read_text(encoding="utf-8"))
            self.assertEqual(data["mode"], "e2e-supplemental")
            self.assertEqual(data["suite"], "supplemental")
            self.assertTrue(data["passed"])
            self.assertEqual(data["summary"]["scenario_count"], 1)

    def test_e2e_combined_preserves_supplied_and_exits_nonzero_on_supplemental_failure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            intents_path = _write_json(Path(tmp) / "intents.json", _sample_intents())
            supp_path = _write_json(Path(tmp) / "supp.json", _sample_supplemental())
            out_dir = Path(tmp) / "out"
            sleeps: list[float] = []
            calls = 0

            def fake_post(url: str, body: dict, token=None, timeout=60):
                nonlocal calls
                if url.endswith("/api/eval/token"):
                    return 200, json.dumps({"token": "tok"}), 5
                calls += 1
                if calls == 1:
                    return 200, _sse([
                        {"type": "text-delta", "delta": "What kind of food would you like?"},
                        {"type": "finish", "finishReason": "stop"},
                    ]), 40
                return 500, "internal error", 30

            with (
                patch.object(e2e_eval, "_http_post_json", side_effect=fake_post),
                patch.object(e2e_eval, "_get_git_commit", return_value="deadbeef1234"),
                patch.object(e2e_eval.time, "sleep", side_effect=lambda s: sleeps.append(s)),
            ):
                code, out, _ = _run_main([
                    "--mode", "e2e",
                    "--base-url", "https://example.invalid",
                    "--intents", str(intents_path),
                    "--supplemental", str(supp_path),
                    "--interval-ms", "1500",
                    "--output-dir", str(out_dir),
                ])

            self.assertEqual(code, 1)
            self.assertEqual(sleeps, [1.5])
            self.assertIn("Status:            PASS", out)
            self.assertIn("Status:            FAIL", out)
            data = json.loads(next(out_dir.glob("*_e2e.json")).read_text(encoding="utf-8"))
            self.assertTrue(data["passed"])
            self.assertEqual(len(data["results"]), 1)
            self.assertFalse(data["supplemental"]["passed"])

            with (
                patch.object(e2e_eval, "_http_post_json", side_effect=lambda url, body, token=None, timeout=60: (
                    (200, json.dumps({"token": "tok"}), 5)
                    if url.endswith("/api/eval/token")
                    else (200, _sse([
                        {"type": "text-delta", "delta": "What kind of food would you like?"},
                        {"type": "finish", "finishReason": "stop"},
                    ]), 40)
                )),
                patch.object(e2e_eval, "run_supplemental_e2e", side_effect=RuntimeError("boom")),
            ):
                code2, out2, _ = _run_main([
                    "--mode", "e2e",
                    "--base-url", "https://example.invalid",
                    "--intents", str(intents_path),
                    "--supplemental", str(supp_path),
                    "--interval-ms", "0",
                    "--output-dir", str(out_dir),
                ])
            self.assertEqual(code2, 1)
            self.assertIn("supplemental_runtime_error:RuntimeError", out2)

    def test_direct_mode_dispatch_ignores_missing_e2e_fixtures(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.json"
            out_dir = Path(tmp) / "out"
            with (
                patch.dict(os.environ, {"MCP_BASE_URL": "https://direct.example.invalid"}, clear=False),
                patch.object(runner, "run_direct", return_value={"mode": "direct", "passed": True}) as mock_direct,
            ):
                code, out, err = _run_main([
                    "--mode", "direct",
                    "--intents", str(missing),
                    "--supplemental", str(missing),
                    "--output-dir", str(out_dir),
                ])
            self.assertEqual(code, 0, err)
            mock_direct.assert_called_once_with("https://direct.example.invalid")
            self.assertIn('"passed": true', out)
            self.assertEqual(len(list(out_dir.glob("*_direct.json"))), 1)

    def test_retrieval_mode_default_and_fixture_selection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "out"
            bad_fixture = _write_json(Path(tmp) / "bad.json", {"version": "", "profiles": {}, "cases": []})
            good_fixture = _write_json(Path(tmp) / "heldout.json", _sample_retrieval_fixture())
            audits = {name: Path(tmp) / f"{name}.log" for name in ("sql", "hybrid", "fallback")}
            for path in audits.values():
                path.write_text("", encoding="utf-8")
            base_args = [
                "--mode", "retrieval",
                "--sql-url", "http://127.0.0.1:3111", "--sql-audit", str(audits["sql"]),
                "--hybrid-url", "http://127.0.0.1:3112", "--hybrid-audit", str(audits["hybrid"]),
                "--fallback-url", "http://127.0.0.1:3113", "--fallback-audit", str(audits["fallback"]),
                "--output-dir", str(out_dir),
            ]
            stub_reports = {"comparison": {"mode": "retrieval-comparison", "passed": True}}

            # Invalid fixture fails before requiring servers.
            code, _, err = _run_main(["--mode", "retrieval", "--fixture", str(bad_fixture)])
            self.assertEqual(code, 2)
            self.assertIn("Retrieval fixture error:", err)

            # Default invocation preserves 2-arg signature and ignores missing E2E fixtures.
            missing = Path(tmp) / "missing.json"
            with patch.object(runner, "run_comparison", return_value=stub_reports) as mock_cmp:
                code, _, err = _run_main(base_args + ["--intents", str(missing), "--supplemental", str(missing)])
            self.assertEqual(code, 0, err)
            self.assertEqual(mock_cmp.call_count, 1)
            self.assertEqual(len(mock_cmp.call_args.args), 2)
            self.assertEqual(mock_cmp.call_args.kwargs, {})

            # Custom fixture fails loudly while run_comparison lacks fixture_path support.
            def two_arg(urls: dict, audit_map: dict) -> dict:
                return stub_reports

            with patch.object(runner, "run_comparison", new=two_arg):
                code, _, err = _run_main(base_args + ["--fixture", str(good_fixture)])
            self.assertEqual(code, 1)
            self.assertIn("does not yet accept a custom fixture argument", err)

            # Custom fixture is forwarded when run_comparison accepts fixture_path.
            seen: dict[str, object] = {}

            def three_arg(urls: dict, audit_map: dict, fixture_path: Path | None = None) -> dict:
                seen["fixture_path"] = fixture_path
                return {"comparison": {"mode": "retrieval-comparison", "passed": False}}

            with patch.object(runner, "run_comparison", new=three_arg):
                code, _, _ = _run_main(base_args + ["--fixture", str(good_fixture)])
            self.assertEqual(code, 1)
            self.assertEqual(seen["fixture_path"], good_fixture.resolve())

            # Explicit default gate-2.10.json fixture works with existing 2-arg contract.
            with patch.object(runner, "run_comparison", return_value=stub_reports) as mock_cmp:
                code, _, err = _run_main(
                    base_args + ["--fixture", str(ROOT / "evals/datasets/gate-2.10.json")]
                )
            self.assertEqual(code, 0, err)
            mock_cmp.assert_called_once()


if __name__ == "__main__":
    unittest.main()
