# Gate 1 compatibility fixtures

Compared with the organizer's AI Engineer brief supplied on 26 December 2026. The [product summary](idea.md), [architecture](architecture.md), and [cart read ADR](adr/004-view-cart.md) record the project decisions.

| Surface | Organizer requirement | Project choice or follow-up |
| --- | --- | --- |
| `POST /api/eval/token` | Accept the quoted JSON profile fields `diet`, `allergens`, `city`, and `budget`. Accept `veg`, `jain`, `eggetarian`, and `nonveg`. Create a fresh user with that profile and return `{"token":"..."}` usable as the MCP bearer token. Explain token acquisition in the README. | The fixture schema requires the four example fields, accepts a nonnegative numeric budget in INR, and allows extra profile fields. The placeholder token is for offline testing. |
| `/mcp` | Expose remote Streamable HTTP at `/mcp` with per-user bearer authentication and typed tool input and output schemas. | Exact HTTP status and body for credential rejection are pending the transport implementation and compatibility check. |
| `view_cart` | Expose the required `view_cart` tool and isolate carts by authenticated user. The brief leaves the field-level cart schema open. | Accept empty arguments and preserve the stored cart and revision. The empty-cart fixture proposes null restaurant and ETA, zero total in INR, no items or warnings, and `can_checkout: false`. Revision zero represents the fresh test cart. The full populated-cart schema belongs with the tool implementation. |

The eight required names match [the tool list](idea.md). The brief gives an eval-token example and leaves the detailed tool schemas to the implementation. The supplied brief gives no unlock timestamp. The public repository creation time is verified, while the after-unlock comparison remains open.

The [JSON fixtures](../tests/fixtures/gate1.json) are replayed in the offline Node tests. Live transport, persistence and isolation are separate gate checks.

## Foundation smoke check

Use Node.js 22 and run `make install`, `make ci`, then `make build`. Start the app with `make dev` and request `http://localhost:3000/api/health`. Expect HTTP 200 and `{"status":"ok"}`. This endpoint checks that the Next.js app responds. Supabase persistence has its own check in roadmap item 1.3.

Vercel can deploy the root as a Next.js project using Node.js 22 with default build settings. The health check works without Supabase credentials. After deployment, request `/api/health` from the public HTTPS URL without an account cookie. Keep deployment credentials in the platform settings.

On 26 December 2026, an unauthenticated request to the [production health endpoint](https://twiggy-iota-nine.vercel.app/api/health) returned HTTP 200 and `{"status":"ok"}`. See the separate database verification below.

## Supabase profile persistence check

For the approved Twiggy database, run `make db-migrate` from the repository root. It uses `DIRECT_URL` from the local `.env` and checks its project reference against `NEXT_PUBLIC_SUPABASE_URL`. Set `DATABASE_URL` in Vercel Production before deploying the app. Both connections use the [Supabase CA certificate](https://supabase.com/docs/guides/platform/ssl-enforcement) to verify the pooler's identity.

Run this check against the deployed Vercel app.

```sh
npm run db:verify-profile -- https://twiggy-iota-nine.vercel.app
```

The command provisions a five-minute probe credential in the private database schema. It uses separate HTTPS requests to write and read a synthetic profile. Each request opens and closes its own database client connection to the pooler. The script checks missing and unknown credentials, rejects a second write for the same probe, and removes the test row afterward. The probe exercises production database persistence. The Supabase Auth identity and application profile model belong to the signup and token work in item 1.4.

On 26 December 2026, the persistence check passed on [Vercel Production](https://twiggy-iota-nine.vercel.app). The public health check also returned HTTP 200 after redeployment.

## Gate 1.4 authentication smoke check

Apply migrations with `make db-migrate` before starting the app. Use `PORT=3101 make dev` and run `npm run auth:smoke`, or pass the deployed HTTPS base URL after `npm run auth:smoke --`. The script checks that two identical eval requests create distinct Supabase identities and stored profiles, verifies the MCP handshake and bearer rejection cases, exercises login with a confirmed synthetic account, and removes the test accounts.

Signup follows the project's email-confirmation policy. When confirmations are enabled, the signup handler returns HTTP 202 and login requires a confirmed account. The offline suite covers that signup response. An inbox confirmation is a separate live check.

The [Production smoke check](https://twiggy-iota-nine.vercel.app) passed for fresh eval identities, profile persistence, confirmed-account login and MCP bearer authentication. The user verified the confirmation email flow on Production, with signup HTTP 202 and login HTTP 200.

## Gate 1.5 cart isolation

The Auth smoke command now also discovers `view_cart`, compares an empty account with a separate seeded account, rejects a caller-supplied user ID and verifies the persisted snapshot after repeated reads. On Vercel Production, the empty response was 220 bytes in 1,419 ms and the first seeded response was 357 bytes in 1,881 ms. These one-run timings include HTTP and authentication.

Gate 1.5 persists cart snapshots privately by authenticated owner and keeps checkout disabled. Catalogue-backed validation and cart mutations land in Gate 2.

## Gate 1.6 direct MCP and Inspector

Run the Python suite against production without an LLM or local credentials. It obtains a fresh synthetic eval identity and checks authentication, MCP initialization, tool schemas and the stored empty cart.

```sh
MCP_BASE_URL=https://twiggy-iota-nine.vercel.app make test-mcp
MCP_BASE_URL=https://twiggy-iota-nine.vercel.app .twiggy/bin/python evals/runner.py --mode direct --output-dir evals/results
```

For the independent Inspector check, get a fresh token as described in the [README](../README.md#get-an-mcp-test-token). Save this configuration outside the repo in a temporary file readable only by your account. Substitute the token locally and remove the file when finished.

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "https://twiggy-iota-nine.vercel.app/mcp",
      "headers": {"Authorization": "Bearer <eval-token>"}
    }
  }
}
```

```sh
npx --yes @modelcontextprotocol/inspector@2.20.0 --cli --config /path/to/private-config.json --server twiggy --protocol-era legacy --stored-auth-only --method tools/list
npx --yes @modelcontextprotocol/inspector@2.20.0 --cli --config /path/to/private-config.json --server twiggy --protocol-era legacy --stored-auth-only --method tools/call --tool-name view_cart
```

Repeat the list command with `Bearer invalid-credential`. Expect Inspector to exit unsuccessfully with `auth_required`. The Python suite expects HTTP 401 for invalid and missing credentials.

On 26 December 2026, both clients discovered the typed tool and got an empty cart, total ₹0, revision 0 and checkout disabled. The Python call took 1,824 ms and returned 220 response bytes. This is one production observation, including network and authentication. Gate 1.5 separately verified that a different account could see its seeded cart without exposing that cart to the fresh account. Full intent evals and model metrics remain later gates.
