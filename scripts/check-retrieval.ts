/** Run the same production build with isolated SQL, hybrid and timeout caches. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseEnv } from "node:util";
import { parseGate1BackendEnv } from "../backend/config/env";
import { verifiedDatabaseUrl } from "../backend/db/migration-target";

function parseArgs(argv: string[]) {
  let fixture: string | undefined;
  let outputDir = "evals/results";
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--fixture") {
      fixture = argv[++i];
      if (!fixture) throw new Error("Missing path after --fixture");
    } else if (arg === "--output-dir") {
      outputDir = argv[++i] ?? "";
      if (!outputDir) throw new Error("Missing path after --output-dir");
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      outputDir = arg;
    }
  }
  return { fixture, outputDir, dryRun };
}

async function validateFixture(fixturePath: string) {
  const validator = spawn(
    ".twiggy/bin/python",
    ["evals/retrieval_eval.py", "--validate", fixturePath],
    { stdio: "inherit" },
  );
  const code = await new Promise<number>((resolve, reject) => {
    validator.once("error", reject);
    validator.once("close", (status) => resolve(status ?? 1));
  });
  if (code !== 0) {
    throw new Error(`Retrieval fixture validation failed: ${fixturePath}`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const selectedFixture = options.fixture ?? "evals/datasets/gate-2.10.json";
  // Validate schema, label eligibility and fallback probe before reading .env or starting servers.
  await validateFixture(selectedFixture);
  if (options.dryRun) return;

  const configured = parseEnv(readFileSync(".env", "utf8"));
  const settings = parseGate1BackendEnv(configured);
  const database = verifiedDatabaseUrl(settings, "DATABASE_URL");
  const scratch = mkdtempSync(join(tmpdir(), "twiggy-retrieval-"));
  const servers: ChildProcess[] = [];
  try {
    const modes = ["sql", "hybrid", "fallback"] as const;
    const cli: string[] = [];
    for (const [index, mode] of modes.entries()) {
      const port = String(3111 + index);
      const origin = `http://127.0.0.1:${port}`;
      const audit = join(scratch, `${mode}.log`);
      const server = spawn(
        process.execPath,
        [
          "--import",
          "./scripts/sql-baseline-guard.mjs",
          "node_modules/next/dist/bin/next",
          "start",
          "--hostname",
          "127.0.0.1",
          "--port",
          port,
        ],
        {
          env: {
            ...process.env,
            ...settings,
            DATABASE_URL: database,
            RETRIEVAL_MODE: mode === "sql" ? "sql" : "hybrid",
            TWIGGY_BASELINE_AUDIT: audit,
            TWIGGY_FALLBACK_SMOKE: mode === "fallback" ? "1" : "",
            GEMINI_API_KEY: mode === "sql" ? "" : configured.GEMINI_API_KEY,
            GROQ_API_KEY: "",
            MEM0_API_KEY: "",
          },
          stdio: ["ignore", "ignore", "ignore"],
        },
      );
      servers.push(server);
      let ready = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        if (server.exitCode !== null) break;
        const health = await fetch(`${origin}/api/health`, {
          signal: AbortSignal.timeout(500),
        }).catch(() => undefined);
        if (health?.ok && server.exitCode === null) {
          ready = true;
          break;
        }
        await setTimeout(300);
      }
      if (!ready)
        throw new Error(
          `Could not start ${mode} on port ${port}. Build the app and check the port.`,
        );
      cli.push(`--${mode}-url`, origin, `--${mode}-audit`, audit);
    }
    const runnerArgs = [
      "evals/runner.py",
      "--mode",
      "retrieval",
      ...cli,
      "--output-dir",
      options.outputDir,
    ];
    if (options.fixture) runnerArgs.push("--fixture", options.fixture);
    const worker = spawn(".twiggy/bin/python", runnerArgs, {
      stdio: "inherit",
      env: {
        ...process.env,
        TWIGGY_EVAL_AUTH_ORIGIN: settings.NEXT_PUBLIC_SUPABASE_URL,
        TWIGGY_EVAL_AUTH_SECRET: settings.SUPABASE_SECRET_KEY,
      },
    });
    process.exitCode = await new Promise<number>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("close", (code) => resolve(code ?? 1));
    });
  } finally {
    await Promise.all(
      servers.map((server) =>
        server.exitCode !== null || server.signalCode !== null
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              server.once("close", () => resolve());
              server.kill();
            }),
      ),
    );
    rmSync(scratch, { recursive: true });
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error
      ? error.message
      : "Retrieval comparison could not start.",
  );
  process.exitCode = 1;
});
