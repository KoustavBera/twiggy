"""Offline regression coverage for the direct MCP runner."""
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "evals"))
import runner


class DirectMcpTest(unittest.TestCase):
    def fake_responses(self, *, result=None, invalid_status=401):
        fixtures = json.loads((Path(__file__).parent / "fixtures/gate1.json").read_text())
        empty = fixtures["viewCart"]["emptyCart"]
        return [
            (200, {"token": "private-fixture-token"}, 12, 33),
            (401, None, 15, 0),
            (invalid_status, None, 13, 0),
            (200, {"id": 1, "jsonrpc": "2.0", "result": {
                "protocolVersion": "2025-03-26", "capabilities": {"tools": {}},
            }}, 11, 46),
            (202, None, 10, 0),
            (200, {"id": 2, "jsonrpc": "2.0", "result": {"tools": [{
                "name": "view_cart", "inputSchema": {"type": "object"},
                "outputSchema": {"type": "object"},
            }]}}, 11, 80),
            (200, {"id": 3, "jsonrpc": "2.0", "result": {
                "structuredContent": empty if result is None else result,
                "content": [{"type": "text", "text": "Your cart is empty."}],
            }}, 26, 220),
        ]

    def test_direct_runs_handshake_discovery_and_call_without_leaking_token(self):
        with patch("direct_mcp.post_json", side_effect=self.fake_responses()) as post:
            report = runner.run_direct("https://example.test")
        self.assertTrue(report["passed"])
        self.assertEqual(report["view_cart"]["response_bytes"], 220)
        self.assertNotIn("private-fixture-token", json.dumps(report))
        self.assertEqual(post.call_args_list[-1].args[1]["method"], "tools/call")

    def test_direct_fails_on_accepted_invalid_credential(self):
        with patch("direct_mcp.post_json", side_effect=self.fake_responses(invalid_status=200)):
            report = runner.run_direct("https://example.test")
        self.assertFalse(report["passed"])

    def test_direct_fails_on_wrong_cart(self):
        with patch("direct_mcp.post_json", side_effect=self.fake_responses(result={"items": []})):
            report = runner.run_direct("https://example.test")
        self.assertFalse(report["passed"])
