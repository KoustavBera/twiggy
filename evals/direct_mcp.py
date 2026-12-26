"""Model-free Gate 1 checks for Twiggy's stateless Streamable HTTP endpoint."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from time import perf_counter
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "gate1.json"
PROTOCOL_VERSION = "2025-03-26"


class DirectCheckError(Exception):
    """A sanitized contract or transport failure."""


class NoRedirects(HTTPRedirectHandler):
    """Keep credentials on their original endpoint."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def post_json(
    url: str, body: dict[str, Any], token: str | None = None, protocol: str | None = None
) -> tuple[int, Any, int, int]:
    headers = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    if protocol is not None:
        headers["MCP-Protocol-Version"] = protocol
    request = Request(url, data=json.dumps(body).encode(), headers=headers)
    start = perf_counter()
    try:
        with build_opener(NoRedirects()).open(request, timeout=30) as response:
            raw = response.read(1_048_577)
            elapsed_ms = round((perf_counter() - start) * 1000)
            if len(raw) > 1_048_576:
                raise DirectCheckError("Response exceeded the direct check size limit")
            return response.status, json.loads(raw) if raw else None, elapsed_ms, len(raw)
    except HTTPError as error:
        with error:
            return error.code, None, round((perf_counter() - start) * 1000), 0
    except (URLError, OSError, ValueError) as error:
        raise DirectCheckError("HTTP request failed or returned invalid JSON") from error


def expect(condition: object, message: str) -> None:
    if not condition:
        raise DirectCheckError(message)


def run_direct(base_url: str) -> dict[str, Any]:
    """Exercise the published fixtures over authenticated HTTPS without a model."""
    report: dict[str, Any] = {
        "mode": "direct",
        "timestamp": datetime.now(UTC).isoformat(),
        "deployment": base_url,
        "model": None,
        "passed": False,
    }
    check = "deployment URL"
    try:
        target = urlsplit(base_url)
        valid_origin = (
            target.hostname
            and not (target.username or target.password or target.query or target.fragment)
            and target.path in ("", "/")
            and (target.scheme == "https" or (
                target.scheme == "http" and target.hostname in ("localhost", "127.0.0.1", "::1")
            ))
        )
        if not valid_origin:
            report.pop("deployment")
            raise DirectCheckError("Use an HTTPS origin or a local HTTP origin without credentials")
        origin = base_url.rstrip("/")
        mcp = f"{origin}/mcp"
        fixture = json.loads(FIXTURES.read_text(encoding="utf-8"))

        check = "eval-token exchange"
        status, payload, _, _ = post_json(f"{origin}/api/eval/token", fixture["evalToken"]["request"])
        expect(status == 200, f"Expected HTTP 200, received {status}")
        expect(
            isinstance(payload, dict)
            and set(payload) == {"token"}
            and isinstance(payload["token"], str)
            and bool(payload["token"]),
            "Expected a bearer token response",
        )
        token = payload["token"]

        init = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": PROTOCOL_VERSION, "capabilities": {},
            "clientInfo": {"name": "twiggy-direct-eval", "version": "1"},
        }}
        for credential, label in ((None, "missing"), ("invalid-credential", "invalid")):
            check = f"{label} bearer"
            status, _, _, _ = post_json(mcp, init, credential)
            expect(status == 401, f"Expected HTTP 401, received {status}")

        def rpc(body: dict[str, Any], protocol: str | None = None) -> tuple[Any, int, int]:
            status, message, elapsed, size = post_json(mcp, body, token, protocol)
            expect(status == 200, f"Expected HTTP 200, received {status}")
            expect(
                isinstance(message, dict) and message.get("jsonrpc") == "2.0"
                and message.get("id") == body["id"] and isinstance(message.get("result"), dict)
                and "error" not in message,
                "Expected a successful matching JSON-RPC response",
            )
            return message["result"], elapsed, size

        check = "MCP initialization"
        handshake, _, _ = rpc(init)
        protocol = handshake.get("protocolVersion")
        expect(protocol == PROTOCOL_VERSION, "Unexpected MCP protocol version")
        status, _, _, _ = post_json(
            mcp, {"jsonrpc": "2.0", "method": "notifications/initialized"}, token, protocol
        )
        expect(status == 202, f"Expected notification HTTP 202, received {status}")

        check = "view_cart discovery"
        discovery, _, _ = rpc({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, protocol)
        tools = discovery.get("tools")
        expect(isinstance(tools, list) and any(
            isinstance(tool, dict) and tool.get("name") == "view_cart"
            and isinstance(tool.get("inputSchema"), dict)
            and isinstance(tool.get("outputSchema"), dict)
            for tool in tools
        ), "Expected view_cart with input and output schemas")

        check = "authenticated view_cart"
        result, elapsed, size = rpc({
            "jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": {"name": "view_cart", "arguments": {}},
        }, protocol)
        expect(not result.get("isError"), "view_cart reported a tool error")
        expected = fixture["viewCart"]["emptyCart"]
        expect(
            json.dumps(result.get("structuredContent"), sort_keys=True)
            == json.dumps(expected, sort_keys=True),
            "Structured cart did not match the empty-cart fixture",
        )
        content = result.get("content")
        expect(isinstance(content, list) and any(
            isinstance(item, dict) and item.get("type") == "text"
            and isinstance(item.get("text"), str) and bool(item["text"].strip())
            for item in content
        ), "Expected a readable cart summary")
        report["view_cart"] = {
            "passed": True, "response_ms": elapsed, "response_bytes": size,
            "cart": expected,
        }
        report["passed"] = True
    except DirectCheckError as error:
        report["failure"] = {"check": check, "reason": str(error)}
    except (OSError, ValueError, KeyError):
        report.pop("deployment", None)
        report["failure"] = {"check": check, "reason": "Invalid configuration or fixture"}
    return report
