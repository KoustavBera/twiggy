/** Browser and bearer MCP clients share a disposable Supabase account. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseEnv, promisify } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { parseGate1BackendEnv } from "../backend/config/env";
import {
  cartSnapshotSchema,
  evalTokenResponseSchema,
} from "../backend/contracts/gate1";
import { verifiedDatabaseUrl } from "../backend/db/migration-target";
import { callCartTool, CartRequestError } from "../frontend/cart-mcp";

const origin = "http://127.0.0.1:3121";
const execFileAsync = promisify(execFile);
let phase = "configuration";

async function run() {
  const settings = parseGate1BackendEnv(parseEnv(readFileSync(".env", "utf8")));
  const database = verifiedDatabaseUrl(settings, "DATABASE_URL");
  const scratch = mkdtempSync(join(tmpdir(), "twiggy-cart-session-"));
  const fixturePath = join(scratch, "oauth.json");
  const session = `twiggy-cart-${randomUUID()}`;
  const playwrightPath = process.env.TWIGGY_PLAYWRIGHT_CLI;
  const cli = (...args: string[]) =>
    execFileAsync(
      playwrightPath ? process.execPath : "npx",
      [
        ...(playwrightPath
          ? [playwrightPath]
          : ["--yes", "--package", "@playwright/cli", "playwright-cli"]),
        `--session=${session}`,
        ...args,
      ],
      { cwd: scratch, timeout: 180_000, maxBuffer: 256_000 },
    );
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(
    settings.NEXT_PUBLIC_SUPABASE_URL,
    settings.SUPABASE_SECRET_KEY,
    options,
  ).auth;
  const server = spawn(
    process.execPath,
    [
      "--import",
      "./scripts/genie-cart-session-guard.mjs",
      "node_modules/next/dist/bin/next",
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      "3121",
    ],
    {
      env: {
        ...process.env,
        ...settings,
        DATABASE_URL: database,
        APP_URL: origin,
        GROQ_API_KEY: "",
        MEM0_API_KEY: "",
        RETRIEVAL_MODE: "sql",
        ORDER_SIMULATION_MODE: "normal",
        TWIGGY_TEST_OAUTH_FIXTURE: fixturePath,
      },
      stdio: "ignore",
    },
  );
  let userId: string | undefined;
  let browserOpened = false;
  let bridge: ReturnType<typeof createServer> | undefined;

  try {
    phase = "loopback server startup";
    for (let attempt = 0; attempt < 20; attempt++) {
      assert.equal(server.exitCode, null);
      if (
        (
          await fetch(`${origin}/api/health`, {
            signal: AbortSignal.timeout(1000),
          }).catch(() => undefined)
        )?.ok
      )
        break;
      await setTimeout(300);
    }
    assert.equal(
      (
        await fetch(`${origin}/api/health`, {
          signal: AbortSignal.timeout(1000),
        })
      ).status,
      200,
    );
    phase = "create disposable user and valid Supabase session";
    const provision = await fetch(`${origin}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        city: "Bengaluru",
        diet: "veg",
        allergens: ["peanut"],
        budget: 2000,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(provision.status, 200);
    const { token } = evalTokenResponseSchema.parse(await provision.json());
    const { data } = await admin.getUser(token);
    assert.ok(
      data.user?.app_metadata.twiggy_eval &&
        data.user.email?.startsWith("eval-"),
    );
    const email = data.user.email;
    assert.ok(email);
    userId = data.user.id;
    const password = randomBytes(32).toString("base64url");
    assert.ok(!(await admin.admin.updateUserById(userId, { password })).error);
    const signer = createClient(
      settings.NEXT_PUBLIC_SUPABASE_URL,
      settings.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      options,
    ).auth;
    const signed = await signer.signInWithPassword({
      email,
      password,
    });
    assert.ok(signed.data.session && signed.data.user?.id === userId);
    const externalSignIn = await signer.signInWithPassword({ email, password });
    assert.ok(
      externalSignIn.data.session && externalSignIn.data.user?.id === userId,
    );
    const bearer = externalSignIn.data.session.access_token;
    const code = randomUUID();
    writeFileSync(
      fixturePath,
      JSON.stringify({ code, session: signed.data.session }),
      { mode: 0o600 },
    );

    phase = "seed cart from the external MCP client";
    const endpoint = new URL("/mcp", origin);
    const initial = cartSnapshotSchema.parse(
      await callCartTool(
        bearer,
        "add_to_cart",
        { dish_id: "D0001", quantity: 1 },
        endpoint,
      ),
    );
    const [item] = initial.items;
    assert.ok(item);

    // Browser driver signals the independent bearer client over an ephemeral loopback route.
    const route = `/${randomUUID()}`;
    bridge = createServer(async (request, response) => {
      if (
        request.url !== route ||
        (request.method !== "GET" && request.method !== "POST")
      ) {
        response.writeHead(404).end();
        return;
      }
      try {
        let reply;
        if (request.method === "POST") {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const { quantity } = JSON.parse(Buffer.concat(chunks).toString());
          assert.ok(
            Number.isInteger(quantity) && quantity >= 1 && quantity <= 5,
          );
          reply = await callCartTool(
            bearer,
            "update_cart",
            { action: "set_quantity", dish_id: item.dish_id, quantity },
            endpoint,
          );
        } else {
          reply = await callCartTool(bearer, "view_cart", {}, endpoint);
        }
        response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(cartSnapshotSchema.parse(reply)));
      } catch {
        response.writeHead(500).end();
      }
    });
    await new Promise<void>((accept) => bridge!.listen(0, "127.0.0.1", accept));
    const address = bridge.address();
    assert.ok(address && typeof address !== "string");
    const script = join(scratch, "scenario.js");
    const scenario = readFileSync(
      "scripts/genie-cart-session-scenario.mjs",
      "utf8",
    ).replace(
      "export async function verifyGenieCart",
      "async function verifyGenieCart",
    );

    writeFileSync(
      script,
      `async (page) => (${scenario})(page, ${JSON.stringify({
        origin,
        authOrigin: new URL(settings.NEXT_PUBLIC_SUPABASE_URL).origin,
        code,
        initial,
        item,
        bridge: `http://127.0.0.1:${address.port}${route}`,
      })})`,
      { mode: 0o600 },
    );

    phase = "launch headless Chrome";
    browserOpened = true;
    await cli("open", "about:blank", "--browser", "chrome");
    phase = "browser callback and cart synchronization";
    const outcome = await cli("run-code", "--filename", script).catch(
      (error: unknown) => {
        if (
          error &&
          typeof error === "object" &&
          "stdout" in error &&
          typeof error.stdout === "string"
        ) {
          const lines = error.stdout.split("\n");
          const start = lines.findIndex((line) => line.startsWith("### Error"));
          const detail = lines
            .slice(start < 0 ? 0 : start + 1)
            .find((line) => line.trim());
          if (detail) throw new Error(`Error: ${detail.trim().slice(0, 350)}`);
        }
        throw error;
      },
    );
    const success =
      "OAuth callback, browser edit reuse, stale approval recovery, focus, explicit refresh, new conversation, reload and tracking passed.";
    const lines = outcome.stdout.split("\n").map((line) => line.trim());
    if (!lines.includes(`"${success}"`) && !lines.includes(success)) {
      const error = lines.find((line) =>
        /^(Error|TimeoutError|locator\.|page\.)/i.test(line),
      );
      throw new Error(
        `Error: ${error ?? "Browser scenario did not return its completion marker"}`,
      );
    }
    console.log(success);
  } finally {
    if (browserOpened) await cli("close").catch(() => undefined);
    bridge?.close();
    server.kill();
    rmSync(scratch, { recursive: true, force: true });
    if (userId) {
      const result = await admin.admin.deleteUser(userId);
      assert.ok(!result.error, "Temporary eval account cleanup failed");
      console.log("Removed temporary eval user.");
    }
  }
}

run().catch((error: unknown) => {
  console.error(`Cart session smoke failed during ${phase}.`);
  if (error instanceof CartRequestError)
    console.error("MCP error code", error.code, error.status);
  if (
    error instanceof Error &&
    (error.message.startsWith("Error:") ||
      error.message.startsWith("TimeoutError:"))
  ) {
    console.error(error.message.split("\n")[0]);
  }
  if (
    error instanceof Error &&
    "stderr" in error &&
    typeof error.stderr === "string"
  ) {
    const line = error.stderr
      .split("\n")
      .find((entry) => /error|browser|daemon/i.test(entry));
    if (line) console.error(line.slice(0, 250));
  }
  process.exitCode = 1;
});
