# Implementation Log — Project Jarvis

> Continuous audit trail of the checkpoint-by-checkpoint build (see
> [implementation-steps.md](implementation-steps.md)). One entry is appended at the end of every
> checkpoint, before pausing for green-light confirmation.

---

### Checkpoint 0: Repository baseline, `.gitignore`, docs
* **What was built:** No new code — verification of the existing baseline. Confirmed the root
  `.gitignore` plus per-folder `.gitignore`s in `jarvis-app/`, `supabase/`, and `mcp-servers/` all
  exist and ignore secrets/runtime data. Confirmed all five planning docs are present in `docs/`
  (`jarvis-description.md`, `jarvis-app-description.md`, `supabase-description.md`,
  `implementation-steps.md`, `temp-claude-questions-and-answers.md`). Ran `git status`
  (working tree clean) and `git check-ignore -v supabase/.env` (matched `supabase/.gitignore:4:.env`,
  proving secrets are ignored).
* **Issues faced:** None.
* **Deviations:** None. The repo was already at the CP0 baseline, so no `chore: repo baseline...`
  commit was needed (nothing to stage).

---

### Checkpoint 1: Central Supabase stack
* **What was built:**
  * `supabase/docker-compose.yml` — full self-hosted stack (compose project `jarvis-supabase`):
    Postgres 17 + pgvector, GoTrue (auth), PostgREST (rest), Realtime, Storage API + imgproxy,
    postgres-meta, Kong API gateway, and Studio. GoTrue configured for mandatory TOTP MFA
    (`GOTRUE_MFA_ENABLED` / `GOTRUE_MFA_TOTP_ENROLL_ENABLED` / `..._VERIFY_ENABLED`),
    `JWT_EXPIRY=3600`, and refresh-token rotation + reuse detection.
  * `supabase/kong/kong.yml` — declarative (DB-less) Kong routes for auth/rest/graphql/realtime/
    storage/meta.
  * `supabase/db/01-jwt.sql`, `supabase/db/02-roles.sql`, `supabase/db/03-realtime.sql` — DB init
    scripts (JWT GUCs, role passwords, `_realtime` schema) mounted into
    `/docker-entrypoint-initdb.d/zzz-*.sql`.
  * `supabase/.env.example` — committed template. `supabase/.env` — generated (git-ignored) with real
    secrets: `POSTGRES_PASSWORD`, `JWT_SECRET` (64 chars), HS256-signed `ANON_KEY` (role `anon`) and
    `SERVICE_ROLE_KEY` (role `service_role`), `SECRET_KEY_BASE`, `REALTIME_DB_ENC_KEY`, dashboard
    password.
  * Pinned image tags: postgres `17.6.1.143`, gotrue `v2.192.0`, postgrest `v14.14`, realtime
    `v2.112.10`, storage-api `v1.66.2`, postgres-meta `v0.96.6`, studio `2026.07.07-sha-a6a04f2`,
    kong `2.8.1`, imgproxy `v3.8.0`.
  * **Verified:** `docker compose down -v && docker compose up -d --wait` → all 9 services
    healthy/running in one shot (`jarvis-db` and `jarvis-realtime` both `restarts=0`); GoTrue health
    OK via Kong (`http://localhost:54321/auth/v1/health`); Studio 200 at `http://localhost:54323`;
    `supabase/.env` confirmed git-ignored.
* **Issues faced:**
  * Docker Desktop daemon was not running at first; started it before bringing the stack up.
  * `supabase/realtime:v2.112.10` crash-looped requiring `METRICS_JWT_SECRET` (in addition to
    `API_JWT_SECRET`) — added it.
  * The `_realtime` schema init originally used `ALTER SCHEMA ... OWNER TO supabase_admin`, which
    fails during init (bootstrap user can't `SET ROLE supabase_admin`) and rolled back the schema
    creation — removed the `ALTER OWNER`.
  * `02-roles.sql` referenced `supabase_functions_admin`, which does not exist in this Postgres image;
    the error aborted DB init, causing a one-time container restart that made dependents bail on the
    first `up`. Removed that role.
  * A follow-up attempt to make `02-roles.sql` defensive with a `DO $$ ... $$` block broke psql
    variable interpolation (`:'pgpass'` is not substituted inside dollar-quoted strings), producing a
    syntax error — reverted to plain `ALTER ROLE ... WITH PASSWORD :'pgpass'` for the six roles that
    exist.
  * The DB briefly flapped healthy→unhealthy during first-init; added `start_period: 45s` to the DB
    healthcheck.
  * Studio reported `unhealthy` even though it served 200 externally: it binds to `$HOSTNAME` (the
    container id), not loopback, so `localhost`/`127.0.0.1` was refused inside the container. Changed
    the healthcheck to target `http://$HOSTNAME:3000/api/platform/profile` via Node's `http` module.
* **Deviations:**
  * **Stack authored by hand (HS256), not copied from upstream.** The current Supabase master
    self-hosting compose has moved to a more complex asymmetric-key model (JWK arrays, publishable/
    secret opaque keys, Lua auth expressions, Logflare/Vector analytics). To keep Phase 1 lean and
    reliable, the stack uses the classic **HS256** `ANON_KEY`/`SERVICE_ROLE_KEY` model with a simple
    Kong config (CORS routing, no key-auth consumers) and **omits** the analytics/Logflare, Vector,
    Edge Functions, and Supavisor (pooler) services.
  * **Pooler (Supavisor) omitted** even though `implementation-steps.md` CP1 lists "pooler." Supavisor
    adds significant configuration/secret surface and failure risk without being needed for Phase 1
    (the Host reaches Postgres via Kong/PostgREST, not the pooler). Can be added later if required.
  * **PostgREST included** although it is not explicitly named in the CP1 "Do" list — it is the REST
    data plane the Supabase client uses and is required for the CP2/CP5 RLS tests.
  * Host-exposed ports set to Supabase's conventional local values: Kong `54321`, Studio `54323`,
    Postgres `54322`.

---

### Checkpoint 2: Central schema, RLS & triggers
* **What was built:**
  * `supabase/migrations/0001_schema.sql` — central tables `public.users` (1:1 with `auth.users`,
    `role` CHECK in `('admin','user')`, `mfa_enabled`), `public.tools` (MCP registry), and
    `public.user_tool_access` (RBAC junction, composite PK). No central `documents` table (each MCP
    server owns its own pgvector DB).
  * `supabase/migrations/0002_rls.sql` — `ENABLE ROW LEVEL SECURITY` on all three tables, a
    `RESTRICTIVE` `require_aal2` policy (`auth.jwt() ->> 'aal' = 'aal2'`) on each, plus permissive
    read policies: `users` self-row only, `tools` readable by any authenticated user,
    `user_tool_access` own-grants only. No write policies for `authenticated` (writes go through the
    service-role key, which bypasses RLS).
  * `supabase/migrations/0003_triggers.sql` — `handle_new_user()` + `on_auth_user_created` trigger
    (syncs `auth.users` → `public.users`); idempotent `grant_default_tools_to_admins()` plus
    `handle_admin_grant()` + `on_user_role_admin` trigger (grants all active tools to a user whenever
    their role becomes `admin`, `ON CONFLICT DO NOTHING`).
  * **Verified:** applied all three migrations to the running `jarvis-db` with `ON_ERROR_STOP=1`;
    the CP2 SQL assertions returned all `t` (three app tables exist, `public.documents` absent,
    `relrowsecurity` on for all three, an `aal2` policy present). Confirmed both triggers and all
    three functions exist.
* **Issues faced:** None. Confirmed the Supabase auth helper functions (`auth.uid()`, `auth.jwt()`,
  `auth.role()`) already exist in the `supabase/postgres` image before writing the RLS policies.
* **Deviations:**
  * The plan's "grant default tools to all admins" is implemented as **grant all `is_active` tools**
    (rather than keying off a `default` flag), because the schema has no default-tool column at this
    checkpoint and the `tools` table is empty until the CP7 web-search seed. Idempotency is preserved
    via `ON CONFLICT DO NOTHING`.
  * Added a **grant trigger** (`on_user_role_admin`) in addition to the callable grant function, to
    satisfy CP2's "grant triggers exist" goal — grants fire automatically on admin promotion.
  * Migrations are applied manually via `psql` (Studio SQL editor / `docker exec`), not through an
    auto-run init mount, matching the plan's "run against the DB" verification step.

---

### Checkpoint 3: Next.js app scaffold
* **What was built:**
  * Scaffolded the Host app into `jarvis-app/` with `pnpm create next-app` — TypeScript, App Router,
    Tailwind CSS v4, ESLint, no `src/` dir, import alias `@/*`, pnpm as the package manager. Produced
    `app/`, `public/`, `next.config.ts`, `tsconfig.json`, `eslint.config.mjs`, `postcss.config.mjs`,
    `package.json`, and `pnpm-lock.yaml`.
  * Added the Phase-1 runtime dependencies: `ai` (Vercel AI SDK, v7.0.20), `@ai-sdk/mcp`,
    `@openrouter/ai-sdk-provider`, `@supabase/supabase-js`, `@supabase/ssr`, `zod`, `mammoth`, `xlsx`.
    `@types/node` is present as a dev dependency (added by the scaffold).
  * Initialized `shadcn/ui` (`npx shadcn init` with defaults / base registry) — wrote
    `components.json`, `components/ui/button.tsx`, `lib/utils.ts`, and injected the theme CSS variables
    into `app/globals.css`.
  * Pinned Node LTS: `.nvmrc` = `24.15.0` and `package.json` `engines.node` = `>=24.15.0`.
  * **Verified:** `node -v` (`v24.15.0`) matches `.nvmrc`; `pnpm build` compiled and prerendered all
    routes successfully; `pnpm lint` reported no problems; `pnpm dev` came up on
    `http://localhost:3000` and the homepage returned HTTP 200 (title "Create Next App").
* **Issues faced:**
  * `pnpm create next-app` aborted its install on pnpm 11 because native build scripts (`sharp`,
    `unrs-resolver`) are blocked by default (`ERR_PNPM_IGNORED_BUILDS`). Resolved by allowing them in
    `pnpm-workspace.yaml` via the pnpm-11 `allowBuilds:` map (`sharp: true`, `unrs-resolver: true`),
    then re-running `pnpm install` so the build scripts ran and install exited cleanly. Note: the
    older `onlyBuiltDependencies` list did **not** take effect on this pnpm version — the `allowBuilds`
    map is the correct mechanism.
* **Deviations:**
  * **Node pinned to 24.15.0 (current LTS "Krypton"), not 22.** The installed toolchain is Node 24
    LTS, so `.nvmrc`/`engines` target it rather than the previous 22 LTS line.
  * **`shadcn init` run with `--defaults`** (base registry, neutral defaults) instead of an
    interactive prompt, to keep the scaffold reproducible/non-interactive.
  * **Turbopack** is the default builder for `next dev`/`next build` in Next.js 16 (used as-is).

---

### Checkpoint 4: Supabase SSR clients + session middleware
* **What was built:**
  * `jarvis-app/lib/supabase/client.ts` — browser client via `createBrowserClient` (anon key only),
    typed with the generated `Database`.
  * `jarvis-app/lib/supabase/server.ts` — per-request, cookie-bound server client via
    `createServerClient` (anon key) with `getAll`/`setAll` cookie handlers backed by `next/headers`
    `cookies()`; `setAll` swallows the "called from a Server Component" case since the proxy refreshes
    sessions.
  * `jarvis-app/lib/supabase/admin.ts` — **server-only** service-role client (imports `server-only`,
    `autoRefreshToken:false`, `persistSession:false`), for privileged writes behind an
    `role='admin'` + `aal2` guard.
  * `jarvis-app/proxy.ts` — session-refresh proxy + route guard. Creates a request-scoped
    `createServerClient`, calls `supabase.auth.getClaims()` (verified JWT — never `getSession()`),
    and redirects unauthenticated visitors to `/login`. Public paths (`/login`, `/mfa`, `/mfa/enroll`,
    `/auth`) pass through; `matcher` excludes `_next/*` static assets and image files.
  * `jarvis-app/.env.local` (git-ignored) — filled with the real local `NEXT_PUBLIC_SUPABASE_URL`
    (`http://localhost:54321`), `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` from
    `supabase/.env`, plus placeholders for the AI-model vars (used from CP6).
  * `jarvis-app/.env.example` — committed template (same keys, no secrets).
  * `jarvis-app/supabase-types.ts` — generated from the running local DB via
    `pnpm dlx supabase gen types typescript --db-url … --schema public` (contains `tools`, `users`,
    `user_tool_access` Row/Insert/Update types).
  * Added the `server-only` package (guards the service-role module at build time).
  * **Verified:** brought the Supabase stack up (`docker compose up -d --wait` → all services
    healthy); `pnpm build` compiled with the Proxy registered; a signed-out request to the protected
    root `/` returned **HTTP 307 → `/login`** while `/login` itself passed through the guard (404 only
    because that page arrives in CP5); grepped `.next/static` (and the whole `.next`) for the
    service-role JWT payload → **no match** (key never reaches any bundle); `pnpm lint` clean.
* **Issues faced:**
  * `pnpm dlx supabase gen types` streams pnpm/Docker progress to stdout/stderr; the first capture
    leaked those lines into `supabase-types.ts`. Regenerated with `pnpm --silent … 2>$null` so only
    the TypeScript reached the file.
  * The `supabase gen types` step pulled the `postgres-meta:v0.96.6` image on first run (one-time).
  * Docker Desktop was not running at the start of the checkpoint; started it before bringing the
    stack up for type generation and the redirect test.
* **Deviations:**
  * **`middleware.ts` → `proxy.ts`.** Next.js 16 deprecated the `middleware` file convention in favor
    of `proxy` (the dev server emitted a deprecation warning for `middleware.ts`). Renamed the file to
    `proxy.ts` and the export to `proxy()` to use the current, warning-free convention; behavior is
    identical to the plan's "SSR proxy using `getClaims()`". The docs still say `middleware.ts`.
  * **Added the `server-only` dependency** (not listed in the CP3/CP4 "Do") to enforce, at build time,
    that the service-role client can never be imported into a Client Component.
  * `.env.local` also carries the AI-model placeholders from
    [jarvis-app-description.md](jarvis-app-description.md) §10 (empty `OPENROUTER_API_KEY`, model IDs)
    so the file is complete ahead of CP6, even though CP4 only strictly needs the three Supabase vars.

---

### Checkpoint 5: Authentication + mandatory MFA
* **What was built:**
  * `jarvis-app/lib/auth/guards.ts` — server-only `requireAal2()` guard: verifies claims via
    `getClaims()` (never `getSession()`), reads `mfa.getAuthenticatorAssuranceLevel()`, and routes
    fail-closed — no session → `/login`, session without a factor → `/mfa/enroll`, session with a
    factor but `aal1` → `/mfa`; returns `{ supabase, claims }` only at `aal2`.
  * `jarvis-app/app/(auth)/login/page.tsx` — email/password sign-in (`signInWithPassword`), then
    `router.replace('/chat')` so the protected layout routes on to MFA as needed.
  * `jarvis-app/app/(auth)/mfa/enroll/page.tsx` — mandatory TOTP enrollment: drops any stale
    unverified factor, `mfa.enroll({ factorType:'totp' })`, renders the QR + manual secret, then
    `mfa.challenge` + `mfa.verify` → `/chat`.
  * `jarvis-app/app/(auth)/mfa/page.tsx` — TOTP challenge/step-up (`listFactors` → `challenge` →
    `verify`) → `/chat`; falls back to `/mfa/enroll` if no verified factor exists.
  * `jarvis-app/app/(app)/layout.tsx` — protected shell: awaits `requireAal2()`, renders a header
    (email + sign-out `'use server'` action calling `supabase.auth.signOut()` → `/login`).
  * `jarvis-app/app/(app)/chat/page.tsx` — placeholder chat page (real streaming UI lands in CP6).
  * `jarvis-app/app/page.tsx` — root now `redirect('/chat')` (the proxy/guard funnels
    unauthenticated hits to `/login`). Root layout `metadata.title` set to "Jarvis".
  * **Test harness (repo root):** `package.json` (private, `type:module`) + `tests/auth-flow.test.mjs`
    (verbatim from the plan). Dev deps installed at the root: `@supabase/supabase-js`, `otplib@^12`,
    `dotenv`.
  * **Verified:** `node tests/auth-flow.test.mjs` → **ALL AUTH-FLOW ASSERTIONS PASSED** (create user →
    aal1 sign-in → RLS blocks at aal1 → TOTP enroll → challenge/verify → `currentLevel=aal2` → RLS
    self-read returns exactly the own row). UI smoke test on `pnpm dev`: `/login` and `/mfa` render
    200; signed-out `/chat` and `/` both return **307 → `/login`**. `pnpm build` compiled all routes;
    `pnpm lint` clean.
* **Issues faced:**
  * **otplib v13 broke the test.** `pnpm add -D otplib` installed 13.4.1, whose ESM entry does not
    provide the named `authenticator` export the plan's script uses (`SyntaxError`). Pinned
    `otplib@^12` (12.0.1), which exposes `authenticator` — test then passed.
  * **Next.js multiple-lockfile warning.** Adding a repo-root `package.json` for the test harness made
    Next.js infer the wrong workspace root (it saw both the root and `jarvis-app` lockfiles). Set
    `turbopack.root = __dirname` in `next.config.ts` to pin the root; warning gone, build green.
* **Deviations:**
  * **Auth-flow test dependencies live at the repo root**, not inside `jarvis-app` as the CP5 "Do"
    `pnpm add -D otplib dotenv` implies. The plan runs the test from the repo root
    (`node tests/auth-flow.test.mjs`, loading `jarvis-app/.env.local`); a root `package.json` +
    `node_modules` is the clean way to make that exact command resolve its imports. `node_modules` is
    git-ignored.
  * **`otplib` pinned to v12** (see Issues) so the documented test script runs unchanged.
  * Auth UI uses plain Tailwind-styled inputs + the existing shadcn `Button` (no extra shadcn input/
    card components pulled) to keep the checkpoint self-contained and offline-friendly.
  * Added `turbopack.root` to `next.config.ts` (config-only; required by the root test harness).
