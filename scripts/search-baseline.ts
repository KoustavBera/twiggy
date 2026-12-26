import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { sqlRanking } from "../backend/commerce/search-ranking";
import { searchResultsSchema } from "../backend/contracts/search";
import fixture from "../tests/fixtures/search-sql-baseline.json";

type Profile = (typeof fixture.profiles)[keyof typeof fixture.profiles];
type Measurement = { elapsed_ms: number; response_bytes: number };
type SearchCall = (
  token: string,
  input: object,
  measure: (result: Measurement) => void,
) => Promise<{ isError?: boolean; structuredContent?: unknown }>;

function hash(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function sourceRevision() {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const paths = git(
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "app",
    "backend",
    "scripts",
    "data",
    "package.json",
    "package-lock.json",
    "next.config.ts",
    "tests/fixtures/search-sql-baseline.json",
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  const hashes = [...new Set(paths)].map((path) => [
    path,
    hash(readFileSync(path)),
  ]);
  return {
    head: git("rev-parse", "HEAD"),
    dirty: Boolean(git("status", "--porcelain")),
    source_sha256: hash(JSON.stringify(hashes)),
  };
}

export async function captureSqlBaseline(
  provision: (profile: Profile) => Promise<string>,
  discover: (token: string) => Promise<unknown>,
  call: SearchCall,
) {
  assert.equal(process.env.RETRIEVAL_MODE, "sql");
  const auditPath = process.env.TWIGGY_BASELINE_AUDIT;
  assert.ok(auditPath);
  assert.deepEqual(sqlRanking, fixture.ranking);

  const runs = [];
  const previousResults = new Map<string, unknown>();
  let toolSchemaHash: string | undefined;
  for (let replay = 1; replay <= 2; replay++) {
    const tokens = {
      bengaluru: await provision(fixture.profiles.bengaluru),
      pune: await provision(fixture.profiles.pune),
    };
    const schemaHash = hash(JSON.stringify(await discover(tokens.bengaluru)));
    assert.equal(schemaHash, (toolSchemaHash ??= schemaHash));
    for (const scenario of fixture.cases) {
      let timing: Measurement | undefined;
      const start = performance.now();
      let actual: { restaurant_id: string; dish_ids: string[] }[] | undefined;
      let passed = false;
      try {
        const key = scenario.profile as keyof typeof tokens;
        const response = await call(tokens[key], scenario.input, (sample) => {
          timing = sample;
        });
        assert.ok(!response.isError);
        const results = searchResultsSchema.parse(response.structuredContent);
        actual = results.restaurants.map(({ id, dishes }) => ({
          restaurant_id: id,
          dish_ids: dishes.map((dish) => dish.id),
        }));
        assert.deepEqual(actual, scenario.expected);
        if (replay === 1) previousResults.set(scenario.id, results);
        else assert.deepEqual(results, previousResults.get(scenario.id));
        passed = true;
      } catch {
        // Keep failed attempts in the baseline while omitting credential-bearing errors.
      }
      runs.push({
        replay,
        case: scenario.id,
        passed,
        elapsed_ms: timing?.elapsed_ms ?? Math.round(performance.now() - start),
        response_bytes: timing?.response_bytes ?? null,
        actual: actual ?? null,
      });
      console.log(
        `${scenario.id}, replay ${replay}: ${passed ? "pass" : "fail"}`,
      );
    }
  }

  const audit = readFileSync(auditPath, "utf8").split("\n");
  const authFetches = audit.filter((entry) => entry === "auth-fetch").length;
  const blockedFetches = audit.filter(
    (entry) => entry === "blocked-fetch",
  ).length;
  const guarded =
    audit.filter((entry) => entry === "guard-started").length === 1 &&
    authFetches >= runs.length;
  const passed =
    guarded && blockedFetches === 0 && runs.every((run) => run.passed);
  const times = runs.map((run) => run.elapsed_ms).sort((a, b) => a - b);
  const percentile = (p: number) => times[Math.ceil(p * times.length) - 1];
  const timestamp = new Date().toISOString();
  const report = {
    timestamp,
    passed,
    mode: "sql",
    model: null,
    model_cost_usd: 0,
    execution:
      "local production build via authenticated Streamable HTTP against seeded Supabase",
    fixture: fixture.version,
    revision: sourceRevision(),
    dataset: {
      restaurants_sha256: hash(readFileSync("data/restaurants.json")),
      dishes_sha256: hash(readFileSync("data/dishes.json")),
    },
    runtime: { node: process.version },
    ranking: sqlRanking,
    tool_schema_sha256: toolSchemaHash,
    profiles: fixture.profiles,
    cases: fixture.cases,
    embedding_evidence: {
      guarded,
      allowed_auth_fetches: authFetches,
      blocked_fetches: blockedFetches,
      embedding_calls: guarded && blockedFetches === 0 ? 0 : null,
    },
    summary: {
      calls: runs.length,
      passed: runs.filter((run) => run.passed).length,
      median_ms: percentile(0.5),
      p95_ms: percentile(0.95),
    },
    runs,
  };
  const path = `evals/results/search-sql-${timestamp.replace(/[:.]/g, "-")}.json`;
  writeFileSync(path, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(`SQL baseline report saved to ${path}`);
  if (!passed) throw new Error("SQL baseline did not pass");
}
