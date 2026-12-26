import assert from "node:assert/strict";
import { test } from "node:test";
import { routeSearchQuery } from "../backend/commerce/search-routing";

test("routes structured searches and exact or unavailable keywords to SQL", () => {
  assert.equal(routeSearchQuery().route, "filter-only");
  for (const query of [
    "Paneer biryani under ₹300",
    "unknown menu item",
    "!!!",
    "Mysore Masala Dosa",
  ]) {
    assert.equal(routeSearchQuery(query).route, "exact");
  }
});

test("detects descriptive and mixed searches and preserves the required keywords", () => {
  assert.deepEqual(routeSearchQuery("Something COMFÓRTING after work"), {
    route: "semantic",
    requiredKeywords: [],
  });
  assert.deepEqual(routeSearchQuery("Something light for dinner"), {
    route: "semantic",
    requiredKeywords: [],
  });
  assert.deepEqual(routeSearchQuery("Comforting paneer dishes"), {
    route: "mixed",
    requiredKeywords: ["paneer"],
  });
  assert.deepEqual(routeSearchQuery("A hearty zucchini gratin"), {
    route: "mixed",
    requiredKeywords: ["zucchini", "gratin"],
  });
  assert.deepEqual(routeSearchQuery("Refreshíng Sweet Corn Soup"), {
    route: "mixed",
    requiredKeywords: ["sweet", "corn", "soup"],
  });
  assert.equal(routeSearchQuery("not light").route, "exact");
});

test("explicit descriptions need no vocabulary list and preserve literal names", () => {
  assert.deepEqual(routeSearchQuery(undefined, "smoky and tangy"), {
    route: "semantic",
    requiredKeywords: [],
  });
  assert.deepEqual(routeSearchQuery("Mysore Dosa", "crisp edges"), {
    route: "mixed",
    requiredKeywords: ["mysore", "dosa"],
  });
  assert.equal(routeSearchQuery("!!!", "crisp edges").route, "exact");
});
