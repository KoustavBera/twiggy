Completed work and planned checks. See the [roadmap](roadmap.md) for acceptance criteria.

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

### Gate 1.6 · Direct MCP and Inspector

- [x] Implemented the model-free direct Python suite and verified it against production.
- [x] Used MCP Inspector 2.20.0 over public HTTPS to discover and call `view_cart`. It matched the Python result and rejected an invalid bearer.
- [x] Recorded the commands, timing and response size. `make ci` passed.
- [ ] Repository creation after unlock remains unverified under 1.1. The supplied organizer brief omitted the unlock time.

## Gate 2 · First conversational order and hybrid search

- [x] **2.1** Added Drizzle catalogue tables, a dish-to-restaurant foreign key and indexes for city and menu lookup. Applied migration `0003_catalogue` to the configured Twiggy Supabase project.
- [x] **2.1** Ran `make db-seed` twice. The first run inserted 120 restaurants and 3,000 dishes. The second inserted zero rows. Both verified every field, original ID, restaurant link and all 430 zero-spice dishes. The JSON fixtures were unchanged.
- [x] **2.2** Added bearer-authenticated profile reads and updates through the shared commerce service. Store delivery address and coordinates alongside city, diet, allergens and budget in the existing private profile row.
- [x] **2.2** Added regression coverage for city-only profiles, invalid coordinates and foreign owner fields. Preserved the eval token request and response contract.
- [x] **2.2** Verified persistence and owner isolation against Twiggy Supabase with `npm run auth:smoke -- http://127.0.0.1:3101 --profiles`. The smoke run removed its temporary accounts.
- [ ] **2.3** Test shared SQL eligibility, totals and ETA.
- [ ] **2.4–2.4a** Verify keyword search through MCP and save the SQL-only baseline with zero embedding calls.
- [ ] **2.4b–2.4c** Document model and storage choices, index all 3,000 dishes and verify reuse and invalidation.
- [ ] **2.4d–2.4e** Verify exact and filter-only bypass, real semantic retrieval, mixed constraints, deduplication and stable ranking.
- [ ] **2.4f–2.4g** Verify cache reuse across different profiles with fresh eligibility, then test safe, visible SQL fallback.
- [ ] **2.5–2.5b** Verify full and targeted menus, personalized flags, injection resistance and rejected unsafe adds.
- [ ] **2.6** Verify deployed discovery directly before checking streaming Genie results and clarification.
- [ ] **2.7–2.9** Verify cart persistence, preview expiry and standard checkout in both clients. Decline creates no order. Block high-value placement.
- [ ] **2.10** Save comparable SQL and hybrid reports with the five M6 metrics and separate evidence of vector use and fallback.

## Gate 4 · Retrieval optimization

- [ ] **4.1–4.2e** Replay both modes after Gate 3. Tune routing, indexing, cache, fusion and fallback separately using the [benchmark protocol](roadmap.md#benchmark-protocol).
- [ ] **4.2f–4.7** Verify substitutions, explanations, recovery and Genie interactions. Record held-out gains, regressions and a fixed failure with zero safety violations.
