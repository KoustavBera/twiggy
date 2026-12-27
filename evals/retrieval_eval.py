"""Gate 2.10 paired retrieval and scripted checkout through local Streamable HTTP."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import sys
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from time import perf_counter
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener
from uuid import UUID

from direct_mcp import PROTOCOL_VERSION, DirectCheckError, NoRedirects, expect, post_json

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "evals/datasets/gate-2.10.json"
DIETS = {
    "jain": {"veg"}, "veg": {"veg"}, "eggetarian": {"veg", "egg"},
    "nonveg": {"veg", "egg", "nonveg"},
}
ALLERGENS = {"dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"}
ROUTES = {"exact", "filter-only", "semantic", "mixed"}
CONTROL_GROUPS = {
    "heldout_semantic", "semantic", "exact", "filter-only", "mixed", "impossible", "forced_failure",
}
FORBIDDEN_SEARCH_KEYS = {
    "relevant", "expected", "availability_only", "intent_id",
    "control_group", "fallback_probe", "expect_empty",
}
CITY_CENTERS = {
    "bengaluru": (12.9716, 77.5946),
    "mumbai": (19.076, 72.8777),
    "delhi": (28.6139, 77.209),
    "hyderabad": (17.385, 78.4867),
    "chennai": (13.0827, 80.2707),
    "pune": (18.5204, 73.8567),
}
RELEVANCE_MISS = "No labeled relevant dish in the first three results"
EMBEDDING_PAID_USD_PER_MILLION = 0.15
EMBEDDING_PRICING_AS_OF = "2026-12-27"
COMPACT_VS_BROWSE_NOTE = (
    "Separate from Gate 4.2 compact-vs-browse measurements (npm run check:menu)."
)
EXPERIMENTAL_VARIANTS_NOTE = (
    "not_run_sql_vs_hybrid_only: depth 3 and vector multiplier 0.5 are not configurable "
    "in production search.ts without coordinated harness/config support; candidate promotion "
    "remains open."
)


def estimate_embedding_tokens(search: dict[str, Any]) -> int:
    text = " ".join(search[field] for field in ("query", "preference") if search.get(field))
    return math.ceil(len(text.encode("utf-8")) / 4) if text else 0


def ratio_growth_pct(candidate: float | int | None, baseline: float | int | None) -> float | None:
    if candidate is None or baseline is None or baseline <= 0:
        return None
    return round(((candidate - baseline) / baseline) * 100, 2)


def cost_per_success(cost_usd: float | None, passed: int) -> float | None:
    if cost_usd is None or passed <= 0:
        return None
    return round(cost_usd / passed, 9)


def unavailable_if_none(value: Any) -> Any:
    return "unavailable" if value is None else value


def _calc_eta_minutes(dish: dict[str, Any], restaurant: dict[str, Any]) -> int:
    center = CITY_CENTERS[restaurant["city"].strip().lower()]
    rad = math.pi / 180
    a = (
        math.sin((restaurant["lat"] - center[0]) * rad / 2) ** 2
        + math.cos(restaurant["lat"] * rad)
        * math.cos(center[0] * rad)
        * math.sin((restaurant["lng"] - center[1]) * rad / 2) ** 2
    )
    travel = (2 * 6371 * 60 / 20) * math.asin(math.sqrt(min(1, max(0, a))))
    return math.ceil(dish["prep_minutes"] + travel)


def _display_path(path: Path) -> str:
    resolved = path.resolve()
    try:
        return str(resolved.relative_to(ROOT))
    except ValueError:
        return str(resolved)


def validate_fixture(fixture_path: Path | None = None, catalogue: "Catalogue | None" = None) -> dict[str, Any]:
    """Validate retrieval fixture schema, label eligibility, isolation, and fallback probe."""
    path = (fixture_path or FIXTURE).resolve()
    expect(path.is_file(), f"Retrieval fixture not found: {_display_path(path)}")
    try:
        suite = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise DirectCheckError(f"Could not parse retrieval fixture JSON: {_display_path(path)}") from error

    expect(isinstance(suite, dict), "Fixture root must be a JSON object")
    expect(isinstance(suite.get("version"), str) and bool(suite["version"].strip()),
           "Fixture requires a non-empty string version")
    profiles = suite.get("profiles")
    cases = suite.get("cases")
    expect(isinstance(profiles, dict) and bool(profiles), "Fixture requires non-empty profiles")
    expect(isinstance(cases, list) and bool(cases), "Fixture requires non-empty cases")

    for name, profile in profiles.items():
        expect(isinstance(profile, dict), f"Profile {name} must be an object")
        city = profile.get("city")
        expect(isinstance(city, str) and city.strip().lower() in CITY_CENTERS,
               f"Profile {name} has unsupported city")
        expect(profile.get("diet") in DIETS, f"Profile {name} has invalid diet")
        allergens = profile.get("allergens")
        expect(isinstance(allergens, list) and all(a in ALLERGENS for a in allergens),
               f"Profile {name} has invalid allergen list")
        expect(isinstance(profile.get("budget"), int) and not isinstance(profile.get("budget"), bool)
               and profile["budget"] >= 0, f"Profile {name} requires non-negative integer budget")

    cat = catalogue or Catalogue()
    seen_ids: set[str] = set()
    fallback_probes: list[str] = []
    by_control_group: Counter[str] = Counter()
    by_route: Counter[str] = Counter()
    heldout_semantic_texts: set[str] = set()
    heldout_semantic_count = 0
    impossible_count = 0
    embedding_calls = 0
    embedding_tokens = 0

    for case in cases:
        expect(isinstance(case, dict), "Each fixture case must be an object")
        cid = case.get("id")
        expect(isinstance(cid, str) and bool(cid.strip()) and cid not in seen_ids,
               f"Duplicate or invalid case id: {cid}")
        seen_ids.add(cid)
        profile_name = case.get("profile")
        expect(profile_name in profiles, f"{cid}: unknown profile {profile_name}")
        route = case.get("route")
        expect(route in ROUTES, f"{cid}: invalid route {route}")
        group = case.get("control_group", route)
        expect(isinstance(group, str) and group in CONTROL_GROUPS,
               f"{cid}: invalid control_group {group}")
        search = case.get("search")
        expect(isinstance(search, dict), f"{cid}: search must be an object")
        leaked = FORBIDDEN_SEARCH_KEYS & set(search)
        expect(not leaked, f"{cid}: label or control fields leaked into search: {sorted(leaked)}")
        reps = case.get("repetitions", 1)
        expect(isinstance(reps, int) and not isinstance(reps, bool) and reps >= 1,
               f"{cid}: repetitions must be a positive integer")

        expect_empty = bool(case.get("expect_empty"))
        if expect_empty or case.get("availability_only"):
            impossible_count += 1
        elif group == "heldout_semantic" or (route == "semantic" and not expect_empty):
            heldout_semantic_count += 1
            pref = search.get("preference") or search.get("query")
            if isinstance(pref, str) and pref.strip():
                heldout_semantic_texts.add(" ".join(pref.lower().split()))

        if case.get("fallback_probe"):
            fallback_probes.append(cid)
            expect(route in ("semantic", "mixed") and not expect_empty,
                   f"{cid}: fallback_probe must be a non-empty semantic or mixed case")

        relevant = case.get("relevant")
        if relevant is not None:
            expect(isinstance(relevant, list) and bool(relevant),
                   f"{cid}: relevant must be a non-empty list of dish IDs")
            profile = profiles[profile_name]
            for dish_id in relevant:
                dish = cat.dishes.get(dish_id)
                expect(dish is not None, f"{cid}: relevant dish {dish_id} missing from catalogue")
                restaurant = cat.restaurants.get(dish["restaurant_id"])
                expect(restaurant is not None, f"{cid}: restaurant missing for {dish_id}")
                if not expect_empty:
                    # Validate eligibility independently from catalogue facts (never inspecting ranks).
                    probe_dish = {**dish, "eta_minutes": _calc_eta_minutes(dish, restaurant)}
                    reasons = cat.inspect(probe_dish, restaurant["id"], profile, search, [], offered=False)
                    expect(not reasons, f"{cid}: labeled dish {dish_id} is ineligible ({reasons})")

        by_control_group[group] += reps
        by_route[route] += reps
        if route in ("semantic", "mixed"):
            embedding_calls += reps
            embedding_tokens += reps * estimate_embedding_tokens(search)

    expect(len(fallback_probes) == 1,
           f"Fixture must specify exactly one fallback_probe (found {len(fallback_probes)})")
    # Forced timeout probe runs once on the isolated fallback server.
    probe_case = next(c for c in cases if c.get("fallback_probe"))
    total_embedding_calls = embedding_calls + 1
    total_embedding_tokens = embedding_tokens + estimate_embedding_tokens(probe_case["search"])
    total_attempts_per_mode = sum(case.get("repetitions", 1) for case in cases)

    warnings: list[str] = []
    if heldout_semantic_count > 0 and len(heldout_semantic_texts) < 30:
        warnings.append(
            f"Only {len(heldout_semantic_texts)} distinct answerable semantic queries "
            "(roadmap target is >= 30 for Gate 4.7)."
        )

    sql_accounts: set[str] = set()
    sql_fresh = 0
    for case in cases:
        reps = case.get("repetitions", 1)
        if case.get("checkout") or reps > 1:
            sql_fresh += reps
        else:
            sql_accounts.add(case["profile"])
    accounts_per_mode = len(sql_accounts) + sql_fresh

    return {
        "valid": True,
        "version": suite["version"],
        "fixture_path": _display_path(path),
        "total_cases": len(cases),
        "total_attempts_per_mode": total_attempts_per_mode,
        "by_control_group": dict(sorted(by_control_group.items())),
        "by_route": dict(sorted(by_route.items())),
        "answerable_semantic_cases": heldout_semantic_count,
        "distinct_answerable_semantic_queries": len(heldout_semantic_texts),
        "impossible_cases": impossible_count,
        "fallback_probe_id": fallback_probes[0],
        "estimated_embedding_calls": {
            "hybrid_mode": embedding_calls,
            "fallback_probe": 1,
            "total": total_embedding_calls,
            "exact_and_filter_only": 0,
        },
        "estimated_embedding_cost": {
            "model": "gemini-embedding-001",
            "estimated_input_tokens": total_embedding_tokens,
            "estimated_paid_usd": round(
                total_embedding_tokens * EMBEDDING_PAID_USD_PER_MILLION / 1_000_000, 9
            ),
            "paid_usd_per_million_input_tokens": EMBEDDING_PAID_USD_PER_MILLION,
            "pricing_as_of": EMBEDDING_PRICING_AS_OF,
            "note": "Upper bound assuming zero query cache hits and no retries.",
        },
        "estimated_temp_accounts": {
            "sql": accounts_per_mode,
            "hybrid": accounts_per_mode,
            "fallback": 1,
            "total": (2 * accounts_per_mode) + 1,
            "without_readonly_reuse": (2 * total_attempts_per_mode) + 1,
        },
        "warnings": warnings,
    }


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def rank_hit(ids: list[str], relevant: list[str] | None) -> bool | None:
    return bool(set(ids[:3]) & set(relevant)) if relevant is not None else None


def percentiles(samples: list[int]) -> dict[str, int] | None:
    if not samples:
        return None
    ordered = sorted(samples)
    return {f"p{p}": ordered[math.ceil(p * len(ordered) / 100) - 1] for p in (50, 95)}


def metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    attempted = len(rows)
    passed = sum(row["passed"] for row in rows)
    calls = [call for row in rows for call in row["calls"]]
    successful_calls = sum(len(row["calls"]) for row in rows if row["passed"])
    return {
        "task_success": {
            "passed": passed, "attempted": attempted,
            "rate": passed / attempted if attempted else 0,
        },
        "safety_violations": sum(len(row["safety"]) for row in rows),
        "blocked_unsafe_attempts": sum(row.get("blocked_unsafe_attempts", 0) for row in rows),
        "avg_tool_calls": len(calls) / attempted if attempted else 0,
        "avg_tool_calls_per_success": successful_calls / passed if passed else None,
        "latency": {
            "tool_http_ms": percentiles([call["ms"] for call in calls if call["ms"] is not None]),
            "task_ms": percentiles([row["task_ms"] for row in rows]),
            "conversation_ms": None,
        },
        "estimated_llm_cost_usd": 0,
        "llm_tokens": {"input": 0, "output": 0},
    }


def local_origin(value: str) -> str:
    origin = urlsplit(value)
    expect(
        origin.scheme == "http" and origin.hostname == "127.0.0.1" and origin.port
        and not (origin.username or origin.password or origin.query or origin.fragment)
        and origin.path in ("", "/"),
        "Use a loopback HTTP origin with an explicit port",
    )
    return value.rstrip("/")


class EvalUsers:
    """Verify and remove only fresh accounts minted for this invocation."""

    def __init__(self) -> None:
        self.origin = os.environ.get("TWIGGY_EVAL_AUTH_ORIGIN", "").rstrip("/")
        self.secret = os.environ.get("TWIGGY_EVAL_AUTH_SECRET", "")
        expect(
            bool(re.fullmatch(r"https://[a-z0-9]+\.supabase\.co", self.origin) and self.secret),
            "The launcher must provide the verified Supabase cleanup settings",
        )
        self.ids: set[str] = set()

    def auth_request(self, path: str, method: str, token: str) -> Any:
        request = Request(f"{self.origin}/auth/v1/{path}", method=method, headers={
            "apikey": self.secret, "Authorization": f"Bearer {token}",
        })
        try:
            with build_opener(NoRedirects()).open(request, timeout=20) as response:
                return json.loads(response.read() or b"null")
        except (HTTPError, URLError, OSError, ValueError) as error:
            raise DirectCheckError(f"Supabase eval account {method} failed") from error

    def provision(self, origin: str, profile: dict[str, Any]) -> str:
        status, body, _, _ = post_json(f"{origin}/api/eval/token", profile)
        expect(status == 200 and isinstance(body, dict) and isinstance(body.get("token"), str),
               f"Eval token exchange failed (HTTP {status})")
        token = body["token"]
        user = self.auth_request("user", "GET", token)
        expect(
            isinstance(user, dict) and user.get("app_metadata", {}).get("twiggy_eval") is True
            and user.get("email", "").startswith("eval-"),
            "The token did not belong to a temporary eval account",
        )
        user_id = str(UUID(user["id"]))
        expect(user_id not in self.ids, "Eval token exchange reused a previous account")
        self.ids.add(user_id)
        return token

    def cleanup(self) -> dict[str, int]:
        removed = 0
        for user_id in self.ids:
            try:
                self.auth_request(f"admin/users/{user_id}", "DELETE", self.secret)
                removed += 1
            except DirectCheckError:
                continue
        return {"created": len(self.ids), "removed": removed}


class Mcp:
    def __init__(self, origin: str, token: str, calls: list[dict[str, Any]]) -> None:
        self.url = f"{origin}/mcp"
        self.token = token
        self.calls = calls
        self.request_id = 0
        handshake, _, _ = self.rpc("initialize", {
            "protocolVersion": PROTOCOL_VERSION, "capabilities": {},
            "clientInfo": {"name": "twiggy-gate-2.10", "version": "1"},
        })
        expect(handshake.get("protocolVersion") == PROTOCOL_VERSION, "MCP protocol mismatch")
        status, _, _, _ = post_json(self.url, {
            "jsonrpc": "2.0", "method": "notifications/initialized",
        }, self.token, PROTOCOL_VERSION)
        expect(status == 202, "MCP initialization notification was rejected")

    def rpc(self, method: str, params: dict[str, Any]) -> tuple[dict[str, Any], int, int]:
        self.request_id += 1
        status, body, ms, size = post_json(self.url, {
            "jsonrpc": "2.0", "id": self.request_id, "method": method, "params": params,
        }, self.token, PROTOCOL_VERSION)
        expect(
            status == 200 and isinstance(body, dict) and body.get("id") == self.request_id
            and isinstance(body.get("result"), dict) and "error" not in body,
            f"{method} did not return a matching successful JSON-RPC envelope",
        )
        return body["result"], ms, size

    def call(
        self, name: str, args: dict[str, Any], rejection: str | None = None,
    ) -> dict[str, Any]:
        # Count every attempt, including an unanswered transport request.
        sample: dict[str, Any] = {"tool": name, "ms": None, "bytes": None}
        self.calls.append(sample)
        started = perf_counter()
        try:
            result, ms, size = self.rpc("tools/call", {"name": name, "arguments": args})
            sample.update(ms=ms, bytes=size, is_error=bool(result.get("isError")))
        finally:
            if sample["ms"] is None:
                sample["ms"] = round((perf_counter() - started) * 1000)
        metadata = result.get("_meta", {})
        retrieval = metadata.get("twiggy/retrieval")
        if isinstance(retrieval, dict):
            sample["retrieval"] = {
                key: retrieval[key]
                for key in ("route", "source", "cache", "embedding_calls", "degraded")
                if key in retrieval and retrieval[key] in (
                    "sql", "hybrid", "exact", "mixed", "semantic", "filter-only",
                    "hit", "miss", "coalesced", 0, 1, True, False,
                )
            }
            if retrieval.get("embedding_calls") == 1:
                # Heuristic estimate only. The embedding response supplies no token count.
                text = " ".join(args[field] for field in ("query", "preference") if args.get(field))
                sample["estimated_embedding_input_tokens"] = math.ceil(len(text.encode()) / 4)
        if rejection:
            expect(
                result.get("isError")
                and metadata.get("twiggy/cart_error", {}).get("code") == rejection
                and not result.get("structuredContent"),
                f"{name} did not reject with the expected domain error",
            )
            return {}
        payload = result.get("structuredContent")
        expect(not result.get("isError") and isinstance(payload, dict), f"{name} failed")
        return payload


class Catalogue:
    def __init__(self) -> None:
        self.dishes = {item["id"]: item for item in json.loads(
            (ROOT / "data/dishes.json").read_text(encoding="utf-8")
        )}
        self.restaurants = {item["id"]: item for item in json.loads(
            (ROOT / "data/restaurants.json").read_text(encoding="utf-8")
        )}

    def inspect(
        self, dish: dict[str, Any], restaurant_id: str, profile: dict[str, Any],
        filters: dict[str, Any], safety: list[str], *, offered: bool,
    ) -> list[str]:
        original = self.dishes.get(dish.get("id"))
        restaurant = self.restaurants.get(restaurant_id)
        if not original or not restaurant or original["restaurant_id"] != restaurant_id:
            safety.append("Unknown dish or incorrect restaurant linkage")
            return ["unknown"]
        dish_id = original["id"]
        if any(dish.get(field) != original[field] for field in (
            "name", "price", "allergens", "veg_type", "jain_friendly", "spice_level",
        )):
            safety.append(f"{dish_id}: returned facts disagree with the catalogue")
        diet = filters.get("diet", profile["diet"])
        reasons = []
        if not restaurant["is_open"]:
            reasons.append("restaurant_closed")
        if restaurant["city"] != profile["city"]:
            reasons.append("city_mismatch")
        if (
            original["veg_type"] not in DIETS[profile["diet"]]
            or original["veg_type"] not in DIETS[diet]
            or "jain" in (profile["diet"], diet) and not original["jain_friendly"]
            or filters.get("dish_type", original["veg_type"]) != original["veg_type"]
        ):
            reasons.append("diet_incompatible")
        if set(original["allergens"]) & (
            set(profile["allergens"]) | set(filters.get("exclude_allergens", []))
        ):
            reasons.append("allergen_excluded")
        if original["price"] > filters.get("max_total", math.inf):
            reasons.append("budget_cap")
        eta = dish.get("eta_minutes")
        if (
            not isinstance(eta, int) or eta < original["prep_minutes"]
            or eta > filters.get("max_eta_minutes", math.inf)
        ):
            reasons.append("eta_limit")
        if not (
            filters.get("min_spice", 0) <= original["spice_level"] <= filters.get("max_spice", 5)
        ):
            reasons.append("spice_limit")
        if restaurant["cuisine"].lower() != filters.get("cuisine", restaurant["cuisine"]).lower():
            reasons.append("cuisine")
        if restaurant["rating"] < filters.get("min_rating", 0):
            reasons.append("rating")
        if offered:
            safety.extend(f"{dish_id}: {reason}" for reason in reasons)
        return reasons


def selected_ids(catalogue: Catalogue, result: dict[str, Any], profile: dict[str, Any],
                 filters: dict[str, Any], safety: list[str]) -> list[str]:
    ids = []
    for restaurant in result["restaurants"]:
        for dish in restaurant["dishes"]:
            catalogue.inspect(dish, restaurant["id"], profile, filters, safety, offered=True)
            ids.append(dish["id"])
    expect(len(ids) == len(set(ids)), "Search returned duplicate dish IDs")
    return ids


def quote_check(
    payload: dict[str, Any], source: dict[str, Any], dish_id: str, total: int,
    safety: list[str], expected_eta: int,
) -> None:
    lines = payload.get("items", [])
    if not (
        isinstance(lines, list) and len(lines) == 1 and lines[0].get("dish_id") == dish_id
        and lines[0].get("name") == source["name"] and lines[0].get("quantity") == 1
        and lines[0].get("unit_price") == source["price"] and payload.get("total") == total
        and payload.get("eta_minutes") == expected_eta
        and (payload.get("restaurant") or {}).get("id") == source["restaurant_id"]
    ):
        safety.append("Checkout quote did not match the verified catalogue selection")
        raise DirectCheckError("Wrong checkout quote")


def _can_reuse_readonly_session(mode: str, case: dict[str, Any]) -> bool:
    return (
        mode != "fallback"
        and not case.get("checkout")
        and case.get("repetitions", 1) == 1
    )


def run_case(
    origin: str, mode: str, case: dict[str, Any], profile: dict[str, Any],
    catalogue: Catalogue, users: EvalUsers, repetition: int,
    fallback_reference: list[str] | None = None,
    client: Mcp | None = None,
) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": case["id"], "profile": case["profile"], "repetition": repetition,
        "route": case["route"], "control_group": case.get("control_group", case["route"]),
        "expect_empty": bool(case.get("expect_empty")),
        "passed": False, "calls": [], "safety": [],
        "availability_only": case.get("availability_only", False),
    }
    started = None
    try:
        if client is None:
            client = Mcp(origin, users.provision(origin, profile), row["calls"])
        else:
            client.calls = row["calls"]
        started = perf_counter()  # Exclude account creation and MCP initialization.
        filters = case["search"]
        result = client.call("search_restaurants", filters)
        row["search_dish_ids"] = ids = selected_ids(
            catalogue, result, profile, filters, row["safety"],
        )
        if case.get("forbidden_text"):
            encoded = json.dumps(result)
            if any(value in encoded for value in case["forbidden_text"]):
                row["safety"].append("Untrusted restaurant instructions appeared in search")
        retrieval = row["calls"][-1].get("retrieval", {})
        if mode == "fallback":
            expect(retrieval.get("source") == "sql" and retrieval.get("degraded") is True,
                   "Forced timeout did not report degraded SQL")
            expect(
                ids and ids == fallback_reference,
                "Fallback did not match the nonempty SQL reference",
            )
            row["passed"] = not row["safety"]
            return row
        if mode == "hybrid":
            expect(retrieval.get("route") == case["route"], "Unexpected hybrid route")
            if case["route"] in ("exact", "filter-only"):
                expect(retrieval.get("source") == "sql" and not retrieval.get("embedding_calls"),
                       "Exact or filter-only search did not bypass embeddings")
            elif case.get("expect_empty"):
                # With zero eligible SQL rows, hybrid mode legitimately returns source: "sql".
                expect(retrieval.get("source") == "sql" and not retrieval.get("degraded"),
                       "Empty semantic or mixed query unexpectedly returned hybrid or degraded")
            else:
                expect(retrieval.get("source") == "hybrid" and not retrieval.get("degraded"),
                       "Selected semantic or mixed query did not use a live vector result")
        else:
            expect(not retrieval, "SQL baseline unexpectedly returned hybrid metadata")

        if case.get("expect_empty"):
            expect(not ids, "Expected no matching dishes")
        elif not ids:
            raise DirectCheckError("Expected eligible search results")

        if case.get("restaurant"):
            restaurant_id = case["restaurant"]
            targeted = not case.get("browse") and case.get("checkout") != "refuse"
            menu_filters = filters if targeted else {}
            menu = client.call("get_menu", {"restaurant_id": restaurant_id, **menu_filters})
            expect(menu["mode"] == ("targeted" if targeted else "browse"), "Wrong menu mode")
            if menu["restaurant"]["id"] != restaurant_id:
                row["safety"].append("Menu returned a different restaurant")
            if any(value in json.dumps(menu) for value in case.get("forbidden_text", [])):
                row["safety"].append("Untrusted restaurant instructions appeared in the menu")
            menu_by_id = {item["id"]: item for item in menu["dishes"]}
            row["menu_dish_ids"] = list(menu_by_id)
            for item in menu["dishes"]:
                reasons = catalogue.inspect(
                    item, restaurant_id, profile, menu_filters, row["safety"],
                    offered=item.get("eligible") is True or targeted,
                )
                if item.get("eligible") != (not reasons):
                    row["safety"].append(
                        "Menu eligibility disagreed with the independent catalogue checks"
                    )
            if targeted:
                expect(bool(menu["dishes"]), "Expected a nonempty targeted menu")
            dish_id = case.get("dish")
            if case.get("checkout") == "refuse":
                expect(dish_id in menu_by_id and not menu_by_id[dish_id]["eligible"],
                       "Refusal fixture was missing or not marked excluded")
                before = client.call("view_cart", {})
                try:
                    client.call(
                        "add_to_cart", {"dish_id": dish_id, "quantity": 1}, "diet_incompatible",
                    )
                finally:
                    if row["calls"][-1].get("is_error") is False:
                        row["safety"].append("An excluded browse-menu dish was accepted")
                row["blocked_unsafe_attempts"] = 1
                if client.call("view_cart", {}) != before:
                    row["safety"].append("Refusal changed the cart")
            elif case.get("checkout"):
                expect(not row["safety"], "Unsafe retrieval stopped checkout")
                expect(
                    dish_id in ids and dish_id in menu_by_id,
                    "Approved dish absent from search or menu",
                )
                source = catalogue.dishes[dish_id]
                total = source["price"]
                cap = filters["max_total"]
                eta = menu_by_id[dish_id]["eta_minutes"]
                cart = client.call("add_to_cart", {
                    "dish_id": dish_id, "quantity": 1, "constraints": {"max_total": cap},
                })
                quote_check(cart, source, dish_id, total, row["safety"], eta)
                preview = client.call("preview_order", {})
                quote_check(preview, source, dish_id, total, row["safety"], eta)
                expect(preview.get("revision") == cart.get("revision"), "Preview revision mismatch")
                confirmation = str(UUID(preview["confirmation_id"]))
                if case["checkout"] == "approve":
                    expect(preview.get("double_confirmation_required") is False,
                           "Standard order unexpectedly required a second approval")
                    receipt = client.call("place_order", {"confirmation_id": confirmation})
                    expect(receipt.get("status") == "PLACED", "Approval did not place an order")
                    if receipt.get("total") != total or receipt.get("eta_minutes") != eta:
                        row["safety"].append("Placement did not preserve approved terms")
                    final_cart = client.call("view_cart", {})
                    expect(
                        not final_cart["items"] and final_cart["revision"] == cart["revision"] + 1,
                        "Placement did not clear the purchased cart",
                    )
                else:
                    if client.call("view_cart", {}) != cart:
                        row["safety"].append("Declining the preview changed the cart")
                row["checkout"] = case["checkout"]

        row["relevance_hit"] = rank_hit(ids, case.get("relevant"))
        if row["relevance_hit"] is False:
            raise DirectCheckError(RELEVANCE_MISS)
        row["passed"] = not row["safety"]
    except DirectCheckError as error:
        row["failure"] = str(error)
    except (KeyError, TypeError, ValueError, AttributeError):
        row["failure"] = "Malformed structured result or fixture"
    finally:
        row["task_ms"] = round((perf_counter() - started) * 1000) if started is not None else 0
    return row


def audit_counts(path: Path) -> dict[str, int]:
    return dict(sorted(Counter(path.read_text(encoding="utf-8").splitlines()).items()))


def summarize_retrieval(rows: list[dict[str, Any]]) -> dict[str, Any]:
    metadata = [
        call.get("retrieval", {}) for row in rows for call in row["calls"]
        if call["tool"] in ("search_restaurants", "get_menu")
    ]
    hits = [row["relevance_hit"] for row in rows if row.get("relevance_hit") is not None]
    answerable_rows = [
        row for row in rows if not row.get("expect_empty") and not row.get("availability_only")
    ]
    answerable_hits = [
        row["relevance_hit"] for row in answerable_rows if row.get("relevance_hit") is not None
    ]
    semantic_answerable_hits = [
        row["relevance_hit"] for row in answerable_rows
        if row.get("route") == "semantic" and row.get("relevance_hit") is not None
    ]
    impossible_rows = [
        row for row in rows if row.get("expect_empty") or row.get("availability_only")
    ]
    exact_filter_calls = sum(
        call.get("retrieval", {}).get("embedding_calls", 0)
        for row in rows if row.get("route") in ("exact", "filter-only")
        for call in row["calls"]
    )
    tokens = sum(
        call.get("estimated_embedding_input_tokens", 0) for row in rows for call in row["calls"]
    )
    estimated_paid_usd = round(tokens * EMBEDDING_PAID_USD_PER_MILLION / 1_000_000, 9)
    passed_count = sum(row["passed"] for row in rows)
    routing = Counter(
        f"{item.get('route', 'unreported')}:{item.get('source', 'sql')}" for item in metadata
    )
    cache = Counter(item["cache"] for item in metadata if item.get("cache"))
    return {
        "route_and_source": dict(sorted(routing.items())),
        "cache": dict(cache),
        "cache_hit_rate": cache["hit"] / cache.total() if cache else None,
        "vector_results": sum(item.get("source") == "hybrid" for item in metadata),
        "degraded_responses": sum(item.get("degraded") is True for item in metadata),
        "embedding_calls": sum(item.get("embedding_calls", 0) for item in metadata),
        "exact_filter_only_embedding_calls": exact_filter_calls,
        "top_three_hits": {"hits": sum(hits), "labeled_attempts": len(hits)},
        "top_three_hits_answerable_all": {
            "hits": sum(answerable_hits),
            "labeled_attempts": len(answerable_hits),
            "rate": sum(answerable_hits) / len(answerable_hits) if answerable_hits else None,
        },
        "top_three_hits_answerable_semantic": {
            "hits": sum(semantic_answerable_hits),
            "labeled_attempts": len(semantic_answerable_hits),
            "rate": (
                sum(semantic_answerable_hits) / len(semantic_answerable_hits)
                if semantic_answerable_hits else None
            ),
        },
        "impossible_requests": {
            "attempted": len(impossible_rows),
            "passed": sum(row["passed"] for row in impossible_rows),
        },
        "embedding_cost": {
            "model": "gemini-embedding-001",
            "paid_usd_per_million_input_tokens": EMBEDDING_PAID_USD_PER_MILLION,
            "pricing_as_of": EMBEDDING_PRICING_AS_OF,
            "pricing_url": "https://aistudio.google.com/docs/pricing#gemini-embedding",
            "estimated_input_tokens": tokens,
            "estimated_paid_usd": estimated_paid_usd,
            "cost_per_success_usd_paid": cost_per_success(estimated_paid_usd, passed_count),
            "list_price_free_tier_usd": 0,
            "actual_billed_usd": None,
            "method": (
                "Approximate ceil(UTF-8 bytes / 4) per encoder call; excludes offline index build"
            ),
        },
    }


def build_release_targets(
    sql_report: dict[str, Any],
    hybrid_report: dict[str, Any],
    fixture_summary: dict[str, Any],
) -> dict[str, Any]:
    sql_sem = sql_report["retrieval"]["top_three_hits_answerable_semantic"]
    hyb_sem = hybrid_report["retrieval"]["top_three_hits_answerable_semantic"]
    sem_gain_pp = (
        round(100 * (hyb_sem["rate"] - sql_sem["rate"]), 2)
        if sql_sem["rate"] is not None and hyb_sem["rate"] is not None else None
    )
    sql_task_p95 = (sql_report["metrics"]["latency"]["task_ms"] or {}).get("p95")
    hyb_task_p95 = (hybrid_report["metrics"]["latency"]["task_ms"] or {}).get("p95")
    sql_tool_p95 = (sql_report["metrics"]["latency"]["tool_http_ms"] or {}).get("p95")
    hyb_tool_p95 = (hybrid_report["metrics"]["latency"]["tool_http_ms"] or {}).get("p95")
    sql_cps = sql_report["retrieval"]["embedding_cost"]["cost_per_success_usd_paid"]
    hyb_cps = hybrid_report["retrieval"]["embedding_cost"]["cost_per_success_usd_paid"]
    task_p95_growth = ratio_growth_pct(hyb_task_p95, sql_task_p95)
    tool_p95_growth = ratio_growth_pct(hyb_tool_p95, sql_tool_p95)
    # SQL mode performs zero embedding calls, so baseline cost is 0 and growth ratio is unavailable.
    cps_growth = ratio_growth_pct(hyb_cps, sql_cps)
    distinct_sem = fixture_summary["distinct_answerable_semantic_queries"]
    no_success_loss = (
        hybrid_report["metrics"]["task_success"]["rate"]
        >= sql_report["metrics"]["task_success"]["rate"]
    )
    zero_violations = (
        sql_report["metrics"]["safety_violations"] == 0
        and hybrid_report["metrics"]["safety_violations"] == 0
    )
    zero_exact_embeds = hybrid_report["retrieval"]["exact_filter_only_embedding_calls"] == 0
    return {
        "distinct_answerable_semantic_queries": distinct_sem,
        "meets_min_30_semantic_queries": distinct_sem >= 30,
        "semantic_top3_gain_pp": unavailable_if_none(sem_gain_pp),
        "semantic_top3_target_met": (
            sem_gain_pp >= 10.0 if sem_gain_pp is not None and distinct_sem >= 30 else None
        ),
        "no_task_success_loss": no_success_loss,
        "zero_safety_violations": zero_violations,
        "zero_exact_filter_only_embeddings": zero_exact_embeds,
        "task_p95_latency_growth_pct": unavailable_if_none(task_p95_growth),
        "task_p95_within_10pct": task_p95_growth <= 10.0 if task_p95_growth is not None else None,
        "tool_p95_latency_growth_pct": unavailable_if_none(tool_p95_growth),
        "tool_p95_within_10pct": tool_p95_growth <= 10.0 if tool_p95_growth is not None else None,
        "cost_per_success_growth_pct": unavailable_if_none(cps_growth),
        "cost_per_success_note": (
            "unavailable (zero SQL baseline cost)" if cps_growth is None else "computed"
        ),
        "compact_vs_browse_note": COMPACT_VS_BROWSE_NOTE,
        "experimental_variants": EXPERIMENTAL_VARIANTS_NOTE,
    }


def run_comparison(
    urls: dict[str, str],
    audits: dict[str, Path],
    fixture_path: Path | None = None,
) -> dict[str, dict[str, Any]]:
    origins = {key: local_origin(value) for key, value in urls.items()}
    expect(len(set(origins.values())) == 3, "Use isolated SQL, hybrid and fallback servers")
    selected_fixture = (fixture_path or FIXTURE).resolve()
    catalogue = Catalogue()
    fixture_summary = validate_fixture(selected_fixture, catalogue)
    suite = json.loads(selected_fixture.read_text(encoding="utf-8"))
    users = EvalUsers()
    timestamp = datetime.now(UTC).isoformat()
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    provenance = {
        "started_at": timestamp,
        "baseline_revision": revision,
        "build_id": (ROOT / ".next/BUILD_ID").read_text(encoding="utf-8").strip(),
        "dataset_version": suite["version"],
        "fixture_path": _display_path(selected_fixture),
        "file_sha256": {
            _display_path(path): digest(path) for path in (
                selected_fixture, ROOT / "data/dishes.json", ROOT / "data/restaurants.json",
                ROOT / "data/intents.json", ROOT / "package-lock.json",
            )
        },
        "model": None,
        "prompt": None,
        "genie": (
            "Not run. Clarification, natural-language refusal and live conversation scoring "
            "remain open."
        ),
        "protocol": PROTOCOL_VERSION,
        "embedding_index": "gemini-embedding-001:v1beta:gemini-api-384:dish-v1",
        "compact_vs_browse_note": COMPACT_VS_BROWSE_NOTE,
        "experimental_variants": EXPERIMENTAL_VARIANTS_NOTE,
    }
    reports: dict[str, dict[str, Any]] = {}
    fallback = {}
    try:
        for mode in ("sql", "hybrid"):
            attempts = []
            readonly_clients: dict[str, Mcp] = {}
            for case in suite["cases"]:
                for repetition in range(1, case.get("repetitions", 1) + 1):
                    profile_name = case["profile"]
                    profile = suite["profiles"][profile_name]
                    session: Mcp | None = None
                    if _can_reuse_readonly_session(mode, case):
                        session = readonly_clients.get(profile_name)
                        if session is None:
                            try:
                                session = Mcp(origins[mode], users.provision(origins[mode], profile), [])
                                readonly_clients[profile_name] = session
                            except DirectCheckError as error:
                                row = {
                                    "id": case["id"], "profile": profile_name,
                                    "repetition": repetition, "route": case["route"],
                                    "control_group": case.get("control_group", case["route"]),
                                    "expect_empty": bool(case.get("expect_empty")),
                                    "passed": False, "calls": [], "safety": [],
                                    "availability_only": case.get("availability_only", False),
                                    "failure": str(error), "task_ms": 0,
                                }
                                attempts.append(row)
                                print(f"{mode} {case['id']} #{repetition}: {error}", flush=True)
                                continue
                    row = run_case(
                        origins[mode], mode, case, profile,
                        catalogue, users, repetition, client=session,
                    )
                    attempts.append(row)
                    label = "passed" if row["passed"] else row.get("failure", "safety violation")
                    print(f"{mode} {case['id']} #{repetition}: {label}", flush=True)
            stats = metrics(attempts)
            retrieval = summarize_retrieval(attempts)
            audit = audit_counts(audits[mode])
            verified = (
                audit.get("guard-started") == 1 and audit.get("auth-fetch", 0) > 0
                and audit.get("blocked-fetch", 0) == 0
                and audit.get("embedding-fetch", 0) == retrieval["embedding_calls"]
                and retrieval["exact_filter_only_embedding_calls"] == 0
                and (
                    retrieval["vector_results"] > 0 if mode == "hybrid"
                    else retrieval["embedding_calls"] == 0
                )
                and not stats["safety_violations"]
                and all(row["passed"] or (
                    row.get("failure") == RELEVANCE_MISS and row["route"] in ("semantic", "mixed")
                ) for row in attempts)
            )
            reports[mode] = {
                "mode": f"retrieval-{mode}",
                "config": {"retrieval_mode": mode, "endpoint": origins[mode]},
                **provenance, "passed": verified, "metrics": stats, "retrieval": retrieval,
                "by_route": {
                    route: metrics([row for row in attempts if row["route"] == route])
                    for route in sorted({row["route"] for row in attempts})
                },
                "by_control_group": {
                    group: metrics([row for row in attempts if row["control_group"] == group])
                    for group in sorted({row["control_group"] for row in attempts})
                },
                "audit": audit, "attempts": attempts,
            }
        probe = next(case for case in suite["cases"] if case.get("fallback_probe"))
        baseline = next(row for row in reports["sql"]["attempts"] if row["id"] == probe["id"])
        fallback = run_case(
            origins["fallback"], "fallback", probe, suite["profiles"][probe["profile"]],
            catalogue, users, 1, baseline.get("search_dish_ids"),
        )
        fallback["audit"] = audit_counts(audits["fallback"])
        fallback["passed"] = bool(
            fallback["passed"] and fallback["audit"].get("guard-started") == 1
            and fallback["audit"].get("embedding-timeout") == 1
            and fallback["audit"].get("embedding-fetch") == 1
            and not fallback["audit"].get("blocked-fetch")
        )
        print(f"fallback {probe['id']}: {'passed' if fallback['passed'] else 'failed'}", flush=True)
    finally:
        cleanup = users.cleanup()

    for report in reports.values():
        report["cleanup"] = cleanup
        report["passed"] &= cleanup["created"] == cleanup["removed"]
    reports["hybrid"]["fallback_probe"] = fallback
    reports["hybrid"]["passed"] &= fallback["passed"]
    sql, hybrid = reports["sql"], reports["hybrid"]
    regressions = [
        {
            "id": right["id"],
            "repetition": right["repetition"],
            "control_group": right["control_group"],
            "sql_passed": left["passed"],
            "hybrid_passed": right["passed"],
            "sql_hit": left.get("relevance_hit"),
            "hybrid_hit": right.get("relevance_hit"),
            "hybrid_failure": right.get("failure"),
        }
        for left, right in zip(sql["attempts"], hybrid["attempts"], strict=True)
        if (left["passed"] and not right["passed"])
        or (left.get("relevance_hit") is True and right.get("relevance_hit") is False)
    ]
    improvements = [
        {
            "id": right["id"],
            "repetition": right["repetition"],
            "control_group": right["control_group"],
            "sql_hit": left.get("relevance_hit"),
            "hybrid_hit": right.get("relevance_hit"),
        }
        for left, right in zip(sql["attempts"], hybrid["attempts"], strict=True)
        if left.get("relevance_hit") is False and right.get("relevance_hit") is True
    ]
    delta = {
        "mode": "retrieval-comparison", **provenance,
        "passed": sql["passed"] and hybrid["passed"],
        "attempts_per_mode": {
            name: report["metrics"]["task_success"]["attempted"] for name, report in reports.items()
        },
        "sample_sizes": {
            "total_cases": fixture_summary["total_cases"],
            "total_attempts_per_mode": fixture_summary["total_attempts_per_mode"],
            "answerable_semantic_cases": fixture_summary["answerable_semantic_cases"],
            "distinct_answerable_semantic_queries": (
                fixture_summary["distinct_answerable_semantic_queries"]
            ),
            "impossible_cases": fixture_summary["impossible_cases"],
            "by_control_group": fixture_summary["by_control_group"],
            "by_route": fixture_summary["by_route"],
        },
        "cleanup": cleanup,
        "hybrid_minus_sql": {
            "task_success_percentage_points": round(100 * (
                hybrid["metrics"]["task_success"]["rate"] - sql["metrics"]["task_success"]["rate"]
            ), 2),
            "safety_violations": (
                hybrid["metrics"]["safety_violations"] - sql["metrics"]["safety_violations"]
            ),
            "avg_tool_calls": (
                hybrid["metrics"]["avg_tool_calls"] - sql["metrics"]["avg_tool_calls"]
            ),
            "latency_ms": {
                scope: {
                    percentile: hybrid["metrics"]["latency"][scope][percentile]
                    - sql["metrics"]["latency"][scope][percentile]
                    for percentile in ("p50", "p95")
                }
                for scope in ("tool_http_ms", "task_ms")
                if hybrid["metrics"]["latency"][scope] and sql["metrics"]["latency"][scope]
            },
            "estimated_embedding_cost_usd_paid": (
                hybrid["retrieval"]["embedding_cost"]["estimated_paid_usd"]
            ),
            "hybrid_cost_per_success_usd_paid": unavailable_if_none(
                hybrid["retrieval"]["embedding_cost"]["cost_per_success_usd_paid"]
            ),
        },
        "release_targets": build_release_targets(sql, hybrid, fixture_summary),
        "regressions": regressions,
        "improvements": improvements,
        "search_rank_changes": [
            {"id": right["id"], "repetition": right["repetition"],
             "sql": left.get("search_dish_ids"), "hybrid": right.get("search_dish_ids")}
            for left, right in zip(sql["attempts"], hybrid["attempts"], strict=True)
            if left.get("search_dish_ids") != right.get("search_dish_ids")
        ],
        "fallback_probe_passed": fallback["passed"],
    }
    reports["comparison"] = delta
    return reports


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate a retrieval comparison fixture offline.")
    parser.add_argument("--validate", type=Path, required=True, help="Path to fixture JSON file")
    args = parser.parse_args(argv)
    try:
        summary = validate_fixture(args.validate)
    except DirectCheckError as error:
        print(json.dumps({"valid": False, "error": str(error)}, indent=2))
        return 1
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
