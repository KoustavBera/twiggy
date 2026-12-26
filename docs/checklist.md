A complete log of what has been done, created, updated, removed or reset:

## Gate 1 · Phases 1 and 2

### Phase 1 · Prerequisites and contracts

- [x] Ran `make doctor` and `make eval-dry`. Confirmed 120 restaurants, 3,000 dishes and 40 intents.
- [x] Confirmed the GitHub repository is public and was created on 25 December 2026 at 18:34:32 IST.
- [ ] Repository timing remains unverified. The supplied brief gives no unlock timestamp. Continue with database verification.
- [x] Recorded the eval-token and empty-cart examples as [compatibility fixtures](gate-1-contracts.md) with offline validation.
- [x] Compared the fixtures with the organizer's brief and recorded which fields are project choices.

### Phase 2 · Application foundation

- [x] Added one root Next.js App Router app, strict TypeScript, ESLint, Prettier and Node 22 CI configuration.
- [x] Reviewed the existing `.env.example` and added a backend configuration validator that reports field names only. Live clients will use it when wired in.
- [x] Added a process health route and deployment exclusions for local credentials and caches.
- [x] Generated the root npm lockfile and verified `make install`. The final npm audit reported zero findings.
- [x] Verified `make dev` over HTTP, `make ci` with six tests, and `make build`. ESLint reported four warnings in existing local agent tooling.
- [x] Deployed the foundation to Vercel and independently verified HTTP 200 and `{"status":"ok"}` from the [public HTTPS health endpoint](https://twiggy-iota-nine.vercel.app/api/health).
- [x] Applied the Drizzle persistence migration to the confirmed Twiggy Supabase project using a verified TLS connection.
- [x] Configured the linked Vercel Production database secret and redeployed. Verified the synthetic profile write and read across separate HTTPS requests and database connections, duplicate-write rejection, and probe cleanup.
- [x] Reran `make ci`, `make build`, and the production health check after the persistence change.

### Gate 1.4 · Supabase and MCP authentication

- [x] Added Supabase signup and password-login API routes.
- [x] Migrated private profiles with ownership enforced by a foreign key to Supabase Auth.
- [x] Added the eval-token endpoint and verified that two identical requests create distinct users and stored profiles against real Supabase.
- [x] Added bearer authentication at `/mcp` and verified the authenticated Streamable HTTP handshake and invalid credential handling.
- [x] Added README token instructions and an offline signup confirmation test.
- [x] User verified production signup HTTP 202 and password login HTTP 200.
- [x] User confirmed receipt of the signup email and completion of verification.
- [x] Configured Vercel Production Supabase Auth settings, deployed, and passed the auth smoke check over public HTTPS. The synthetic accounts were removed and the public health check passed.

### Gate 1.5 · Authenticated cart reads

- [x] Applied the private carts migration and made eval provisioning create an initial empty cart.
- [x] Deployed typed `view_cart` with owner-scoped reads based on verified Supabase credentials.
- [x] Ran CI and the production build.
- [x] Verified live MCP discovery, two-user isolation, rejected foreign user arguments, unchanged stored cart on repeat reads, and synthetic account cleanup.
- [x] Documented how to exercise signup and email confirmation. The user completed the real-inbox check under 1.4.
