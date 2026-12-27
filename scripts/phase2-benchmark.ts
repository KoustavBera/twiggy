// Read-only component comparisons. Live transport and SQL safety are checked separately.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { parseEnv } from "node:util";
import { loadCatalogue } from "../backend/db/catalogue";
import { prepareDishes, indexVersion } from "../backend/db/dish-index";
import { createQueryEmbeddingCache } from "../backend/commerce/query-embedding-cache";
import { encodeTexts } from "../backend/commerce/query-embedding";
import { routeSearchQuery } from "../backend/commerce/search-routing";
import {
  mergeHybridResults,
  rankKeywordCandidates,
  type SearchCandidate,
} from "../backend/commerce/search-ranking";
import { travelMinutes } from "../backend/commerce/checks";

const catalogue = loadCatalogue();
const restaurant = catalogue.restaurants.find((r) => r.id === "R001")!;
assert.ok(restaurant.is_open && restaurant.city === "Bengaluru");
const rows: SearchCandidate[] = catalogue.dishes
  .filter((d) => d.restaurant_id === restaurant.id)
  .map((d) => ({
    dish_id: d.id,
    dish_name: d.name,
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    restaurant_rating: restaurant.rating,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    price: d.price,
    spice_level: d.spice_level,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    allergens: d.allergens,
    eta_minutes: Math.ceil(
      d.prep_minutes +
        travelMinutes(restaurant, { lat: 12.9716, lng: 77.5946 }),
    ),
  }));
const eligible = (jain = false) =>
  rows.filter(
    (r) =>
      r.veg_type === "veg" &&
      !r.allergens.includes("peanut") &&
      (!jain || r.jain_friendly),
  );
const tokens = (s: string) => Math.ceil(Buffer.byteLength(s) / 4);
const cost = (texts: string[]) => {
  const n = texts.reduce((a, t) => a + tokens(t), 0);
  return { estimated_tokens: n, estimated_paid_usd: (n * 0.15) / 1e6 };
};
const stats = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    n: sorted.length,
    p50_ms: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95_ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
};
const routes = [
  ["exact", "Mysore Masala Dosa", undefined],
  ["filter-only", undefined, undefined],
  ["semantic", undefined, "soft steamed breakfast"],
  ["mixed", "dosa", "crisp crepe"],
  ["exact", "Lemon Rice", undefined],
  ["mixed", "hearty dosa", undefined],
] as const;
const probes = [
  { split: "dev", text: "soft steamed breakfast", label: /idli/i },
  { split: "dev", text: "savory semolina porridge", label: /upma/i },
  { split: "dev", text: "crisp crepe", query: "dosa", label: /masala dosa/i },
  { split: "held-out", text: "fried lentil doughnut", label: /vada/i },
  { split: "held-out", text: "potato filled rice crepe", label: /dosa/i },
  {
    split: "held-out",
    text: "steamed rice cakes with lentil soup",
    label: /idli/i,
  },
  { split: "held-out", text: "large portion", query: "vada", label: /large/i },
  {
    split: "held-out",
    text: "regular serving",
    query: "upma",
    label: /regular/i,
  },
  { split: "held-out", text: "very hot", query: "dosa", label: /mysore/i },
];
async function replay(ttlMs: number, timeoutMs: number) {
  let clock = 0,
    latency = 0,
    delay = 0;
  const lookup = createQueryEmbeddingCache(
    async () => {
      latency = Math.min(delay, timeoutMs);
      if (delay >= timeoutMs) throw new Error("simulated timeout");
      return [1];
    },
    { ttlMs, now: () => clock },
  );
  const samples = [];
  // A fixed clock controls expiry independently of machine speed.
  for (const [i, at] of [
    0, 10000, 90000, 310000, 320000, 950000, 970000,
  ].entries()) {
    clock = at;
    latency = 0;
    delay = [300, 300, 300, 1500, 300, 12000, 300][i];
    const query = "soft steamed breakfast";
    const hit = await lookup(query, indexVersion);
    const jain = i % 2 === 1;
    const candidates = eligible(jain);
    const result = rankKeywordCandidates(candidates, {}).slice(0, 3);
    assert.ok(
      result.length &&
        result.every(
          (r) => !r.allergens.includes("peanut") && (!jain || r.jain_friendly),
        ),
    );
    samples.push({
      at,
      jain,
      cache: hit.cache,
      latency,
      vector_available: !!hit.vector,
      ids: result.map((r) => r.dish_id),
      calls: hit.embedding_calls,
    });
  }
  const calls = samples.reduce((n, s) => n + s.calls, 0);
  return {
    ttlMs,
    timeoutMs,
    samples,
    calls,
    hit_rate: 1 - calls / samples.length,
    fallback_rate:
      samples.filter((s) => !s.vector_available).length / samples.length,
    nonempty_sql_tasks: samples.filter((s) => s.ids.length).length,
    estimated_query_cost: cost(Array(calls).fill("soft steamed breakfast")),
    simulated_cold: stats(samples.filter((s) => s.calls).map((s) => s.latency)),
    simulated_warm: stats(
      samples.filter((s) => !s.calls).map((s) => s.latency),
    ),
    simulated_all: stats(samples.map((s) => s.latency)),
  };
}

async function vectors() {
  const apiKey =
    process.env.GEMINI_API_KEY ??
    parseEnv(readFileSync(".env", "utf8")).GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY required for --gemini");
  const documents = prepareDishes(catalogue);
  const trusted = documents
    .filter((d) => rows.some((r) => r.dish_id === d.dish_id))
    .map((d) => d.text);
  const names = rows.map((r) => r.dish_name);
  const queries = probes.map((p) =>
    [p.query, p.text].filter(Boolean).join(" "),
  );
  const docs = await encodeTexts([...trusted, ...names], "RETRIEVAL_DOCUMENT", {
    apiKey,
  });
  const vectors = await encodeTexts(queries, "RETRIEVAL_QUERY", { apiKey });
  const variants = [
    { name: "baseline", offset: 0, k: 30, weight: 1 },
    { name: "name-only", offset: rows.length, k: 30, weight: 1 },
    { name: "k3", offset: 0, k: 3, weight: 1 },
    { name: "k10", offset: 0, k: 10, weight: 1 },
    { name: "vector-half", offset: 0, k: 30, weight: 0.5 },
    { name: "vector-double", offset: 0, k: 30, weight: 2 },
  ];
  const results = variants.map((config) => {
    const attempts = probes.map((probe, i) => {
      const times: number[] = [];
      let ids: string[] = [];
      for (let n = 0; n < 20; n++) {
        const start = performance.now();
        const keyword = rankKeywordCandidates(eligible(), {
          query: probe.query,
        });
        const nearest = keyword
          .map((row) => {
            const vec =
              docs[
                config.offset + rows.findIndex((r) => r.dish_id === row.dish_id)
              ];
            return {
              row,
              score: vec.reduce((sum, v, j) => sum + v * vectors[i][j], 0),
            };
          })
          .sort(
            (a, b) =>
              b.score - a.score || a.row.dish_id.localeCompare(b.row.dish_id),
          )
          .slice(0, config.k)
          .map((x) => x.row);
        const matches = mergeHybridResults(
          keyword.slice(0, 30),
          nearest,
          1,
          undefined,
          config.weight,
        ).restaurants.flatMap((r) => r.dishes);
        times.push(performance.now() - start);
        assert.ok(
          matches.length &&
            matches.every((d) => keyword.some((r) => r.dish_id === d.id)),
        );
        const next = matches.map((d) => d.id);
        if (n) assert.deepEqual(next, ids);
        ids = next;
      }
      const relevant = eligible()
        .filter(
          (r) =>
            probe.label.test(r.dish_name) &&
            (!probe.query || r.dish_name.toLowerCase().includes(probe.query)),
        )
        .map((r) => r.dish_id);
      assert.ok(relevant.length);
      return {
        split: probe.split,
        query: queries[i],
        ids,
        relevant,
        hit: ids.some((id) => relevant.includes(id)),
        local_lookup: stats(times),
      };
    });
    return { ...config, attempts };
  });
  const comparison = results.flatMap((r) =>
    ["dev", "held-out"].map((split) => {
      const samples = r.attempts.filter((a) => a.split === split);
      const baseline = results[0].attempts.filter((a) => a.split === split);
      const hits = samples.filter((a) => a.hit).length;
      return {
        variant: r.name,
        split,
        hits,
        total: samples.length,
        top3: hits / samples.length,
        delta_hits: hits - baseline.filter((a) => a.hit).length,
        regressions: samples
          .filter((a, i) => !a.hit && baseline[i].hit)
          .map((a) => a.query),
      };
    }),
  );
  return {
    comparison,
    results,
    query_cost: cost(queries),
    sample_index: { trusted: cost(trusted), name_only: cost(names) },
    projected_full_index: {
      trusted: cost(documents.map((d) => d.text)),
      name_only: cost(catalogue.dishes.map((d) => d.name)),
    },
  };
}

async function main() {
  const routing = routes.map(([expected, query, preference]) => {
    const { route } = routeSearchQuery(query, preference);
    assert.equal(route, expected);
    return { query, preference, route };
  });
  const candidateTerms = new Set(["crisp", "smoky"]);
  const routingComparison = [
    "crisp dosa",
    "something smoky",
    "not smoky",
    ...new Set(catalogue.dishes.map((d) => d.name)),
  ].map((query) => {
    const baseline = routeSearchQuery(query).route;
    const candidate = routeSearchQuery(query, undefined, candidateTerms).route;
    if (query !== "crisp dosa" && query !== "something smoky")
      assert.equal(candidate, "exact");
    return { query, baseline, candidate };
  });
  const routingChanges = routingComparison.filter(
    (r) => r.baseline !== r.candidate,
  );
  const simulation = [];
  for (const [ttl, timeout] of [
    [300000, 10000],
    [60000, 10000],
    [900000, 10000],
    [300000, 1000],
    [300000, 2500],
  ])
    simulation.push(await replay(ttl, timeout));
  const sample = process.argv.includes("--gemini") ? await vectors() : null;
  const timestamp = new Date().toISOString();
  const report = {
    timestamp,
    indexVersion,
    scope:
      "R001 local CPU sample, synthetic cache and timeout clock. No live SQL, MCP or Genie latency.",
    pricing:
      "2026-12-27 retrieval_eval.py estimate, USD 0.15 per million tokens, ceil(UTF8 bytes / 4), excludes retries",
    routing,
    routingChanges,
    protected_names: routingComparison.length - 3,
    simulation,
    sample,
  };
  mkdirSync("evals/results", { recursive: true });
  const path =
    "evals/results/" + timestamp.replace(/[:.]/g, "-") + "-phase2.json";
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.table(
    simulation.map(
      ({
        ttlMs,
        timeoutMs,
        calls,
        hit_rate,
        fallback_rate,
        simulated_all,
      }) => ({
        ttlMs,
        timeoutMs,
        calls,
        hit_rate,
        fallback_rate,
        ...simulated_all,
      }),
    ),
  );
  if (sample) console.table(sample.comparison);
  console.log(path);
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Benchmark failed");
  process.exitCode = 1;
});
