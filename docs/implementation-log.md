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

---

### Checkpoint 6: Chat + LLM streaming (session-only history)
* **What was built:**
  * `jarvis-app/lib/ai/provider.ts` — provider-agnostic model resolution: a single
    `createOpenRouter({ apiKey })` provider, with `chatModel()` / `embeddingModel()` resolving the
    concrete models purely from env (`CHAT_MODEL_ID` / `EMBEDDING_MODEL_ID`). `import 'server-only'`
    keeps the API key server-side.
  * `jarvis-app/lib/ai/context.ts` — the chat-model context-budget guardrail (§5.3). Derives the
    input budget from `CHAT_MODEL_CONTEXT_LENGTH − CHAT_MODEL_MAX_OUTPUT_TOKENS − safety margin`,
    estimates tokens (chars/4), and once over budget condenses the *older* turns into a single summary
    `system` message (via `generateText`, itself output-capped) while keeping the newest turns —
    always including the current user prompt — verbatim: a running summary, not a hard truncation.
  * `jarvis-app/app/api/chat/route.ts` — `streamText` Route Handler (Node runtime). Fail-closed
    `verifyAal2()` gate first, then `convertToModelMessages` → guardrail → `streamText` →
    `toUIMessageStreamResponse`. Errors are logged server-side and surfaced to the client as a single
    friendly sentence (no stack traces): stream errors via `onError`, setup errors (e.g. missing
    `OPENROUTER_API_KEY`) via a `503` JSON body.
  * `jarvis-app/lib/auth/guards.ts` — added `verifyAal2()`, a **non-redirecting** aal2 check that
    returns `{ ok: false }` (vs. the page/layout `requireAal2()` which throws a redirect), so the API
    route can answer with a proper HTTP status.
  * `jarvis-app/app/(app)/chat/page.tsx` — `useChat` UI backed by `sessionStorage` (§6.3): restores
    history on mount (effect, to avoid an SSR/CSR hydration mismatch), persists on every change, and a
    **"New Chat"** button that stops any stream, clears messages, and removes the stored key. Enter to
    send, Shift+Enter for newline, Stop button while streaming, friendly inline error banner.
  * **Deps:** added `@ai-sdk/react@^4` (hosts `useChat` for AI SDK v7).
* **Issues faced:**
  * **`@ai-sdk/react` major had to match `ai@7`.** `pnpm add @ai-sdk/react` first pulled `2.0.212`,
    which depends on `ai@5`; its `DefaultChatTransport`/`ChatTransport` types (SharedV2 metadata) were
    incompatible with our `ai@7` (SharedV4), failing `tsc`. Fixed by pinning `@ai-sdk/react@^4`
    (4.0.21), which targets `ai@7`.
  * **`convertToModelMessages` is async in v7** — it returns `Promise<ModelMessage[]>`, so it must be
    `await`ed before the guardrail/`streamText`.
  * **ESLint `react-hooks/set-state-in-effect`.** The hydration effect called a `useState` setter
    (`setHydrated`) directly. Replaced the `hydrated` state with a `useRef` flag to gate persistence.
  * **Stale dev-server bundle after the mid-session dep swap.** With `pnpm dev` already running, the
    `@ai-sdk/react` 2→4 change left a corrupt proxy bundle → every route 500'd with
    `adapterFn is not a function`. Cleared `.next` and restarted; all routes healthy again. (The
    production `pnpm build` was always clean — this only affected the long-lived dev process.)
* **Verified:**
  * `pnpm lint` clean; `pnpm build` compiled all routes (`/api/chat` dynamic, `/chat` dynamic, Proxy
    registered), TypeScript passed.
  * Auth/redirect smoke test (dev): unauthenticated `POST /api/chat`, `GET /chat`, and `GET /` all
    **307 → `/login`** (proxy layer); `GET /login` → **200**. The route's `verifyAal2()` is the
    second, aal2-specific fail-closed gate behind the proxy (defense in depth).
  * **Deferred to manual verify (needs a real key):** live token streaming for "hello", refresh-keeps-
    history / New-Chat-clears / tab-close-wipes, and the friendly-error path for a bad
    `OPENROUTER_API_KEY` — all require a populated `OPENROUTER_API_KEY` in `jarvis-app/.env.local`
    (currently empty) and a signed-in aal2 session.
* **Deviations:**
  * **No standalone summarization model call in the normal path.** The guardrail only invokes
    `generateText` when a session's input actually exceeds the derived input budget (≈ `CHAT_MODEL_
    CONTEXT_LENGTH − CHAT_MODEL_MAX_OUTPUT_TOKENS`) — typical chats never trigger it, so there is no
    per-turn summarization cost.
  * **Unauthenticated `/api/chat` returns a 307 redirect (proxy), not the route's 401.** The proxy
    intercepts before the handler; the route-level `verifyAal2()` 401 still governs authenticated-but-
    sub-aal2 calls. Kept as-is (defense in depth) rather than excluding `/api` from the proxy.

### Checkpoint 6 (follow-up): ZDR enforcement + chat message interactions
* **What was built:**
  * `jarvis-app/lib/ai/provider.ts` — `chatModel()` now enforces **Zero Data Retention** by passing
    OpenRouter routing preferences `{ provider: { zdr: true, data_collection: 'deny' } }`: routing is
    restricted to endpoints that do not retain prompts, and any provider that would store request data
    is refused. Fail-closed, consistent with the sovereign-assistant posture.
  * `jarvis-app/app/(app)/chat/page.tsx` — message-level interactions on hover:
    * **User prompts** show a **Copy** action on hover; the **most recent** user prompt additionally
      shows an **Edit** action. Older prompts get Copy only.
    * **Edit** swaps the bubble for an inline `textarea` (Enter submits, Shift+Enter newlines, Escape
      cancels). Submitting **replaces the turn in place** — it drops that user message and everything
      after it (its previous answer) via `setMessages(messages.slice(0, index))`, then `sendMessage`
      resends the edited text so the assistant **regenerates** rather than appending a new turn.
    * **Assistant replies** reveal a **Copy** action *beneath* the response (Gemini-style layout). The
      toolbar is suppressed on the assistant message that is actively streaming.
    * Added a reusable `CopyButton` (ghost `Button` + `lucide-react` `Copy`/`Check`, transient
      "Copied" feedback via `navigator.clipboard`). Hover reveal uses Tailwind
      `opacity-0 group-hover:opacity-100 focus-within:opacity-100` (keyboard-focus accessible).
* **Issues faced:**
  * None blocking. The edit-in-place relies on `setMessages` updating the chat store synchronously
    before `sendMessage` reads it, which the AI SDK v7 store guarantees.
* **Verified:**
  * `pnpm lint` clean (exit 0); `pnpm build` compiled all routes; TypeScript passed. The OpenRouter
    provider types confirm `OpenRouterChatSettings.provider.zdr` / `data_collection` exist, so ZDR is
    type-checked, not string-guessed.
* **Deviations:**
  * ZDR is combined with `data_collection: 'deny'` (stricter than the requested `zdr: true` alone) so
    a provider can neither retain nor collect prompt data — the safer default for this project.
  * **Chat model changed for ZDR compatibility.** Enforcing `zdr: true` returned `404` for
    `qwen/qwen3-30b-a3b-thinking-2507` — its only OpenRouter provider (Alibaba) is not a ZDR endpoint.
    Switched to `qwen/qwen3-235b-a22b-thinking-2507` (same Qwen "thinking" family), which has three ZDR
    endpoints (DeepInfra 262144/32768, Novita 131072/32768, Venice 128000/16384). Because ZDR routing
    may land on any of them, `CHAT_MODEL_CONTEXT_LENGTH`/`CHAT_MODEL_MAX_OUTPUT_TOKENS` are set to the
    **safe floor** (128000 / 16384) so no request can exceed whichever ZDR endpoint serves it. Verified
    live: strict `zdr:true` + `data_collection:'deny'` returns a normal completion.

---

### Checkpoint 7: MCP client infrastructure
* **What was built:**
  * `jarvis-app/lib/mcp/registry.ts` — `loadActiveServers(supabase)` reads the active MCP servers from
    the central registry (`public.tools` where `is_active = true`) and normalizes each row to a
    camelCase `McpServer` (`id`, `name`, `description`, `endpointUrl`, `rootFolderPath`). The Supabase
    client is injected (not created inside), so the query runs under the caller's own RLS context and
    the module stays side-effect free and unit-testable. Throws on a query error so the caller can fail
    closed. The DB is the single runtime source of truth — server URLs are never hard-coded (§5.1).
  * `jarvis-app/lib/mcp/authorize.ts` — the **fail-closed binary RBAC gate** (§5.5).
    `authorizedToolIds(supabase, userId)` resolves the user's granted `tool_id`s from
    `public.user_tool_access`; it returns an **empty set** on a missing user id (no query issued), a
    query error, or no rows — access is never widened on failure. `authorizeServers(supabase, userId,
    servers)` filters the active registry down to only the granted servers, yielding `[]` for an
    unconfigured user (least privilege → the model gets no tool surface).
  * `jarvis-app/lib/mcp/client.ts` — the embedded MCP Client (§5.2). `connectServer(server)` opens one
    `createMCPClient` per server over **Streamable HTTP** (`transport.type: 'http'`), naming the client
    `jarvis-host` and defaulting `maxRetries` to `0` (raised only for idempotent reads).
    `withServerClient(server, fn)` runs a callback with the client and **always `close()`s it in
    `finally`**, so no transport leaks even when `fn` throws.
  * `jarvis-app/lib/mcp/resilience.ts` — the graceful-offline wrapper (§12.1). `wrap(tool, fn,
    { timeoutMs })` bounds each interaction with an `AbortController`-backed timeout, races it against
    the call, and **converts any throw/timeout into a controlled `{ status: 'unavailable', tool,
    reason }`** (`reason` ∈ `offline` | `timeout` | `error`) instead of re-throwing; successes pass
    through untouched. Network-level failures (e.g. `ECONNREFUSED`, `fetch failed`) classify as
    `offline`; timeouts as `timeout`. Offline/timeout events are logged server-side for the audit
    trail. Exposes an `isUnavailable()` type guard. All four modules `import 'server-only'`.
  * `jarvis-app/.env.example` + `.env.local` — added the optional `MCP_TOOL_TIMEOUT_MS` (default
    `10000`) and `MCP_MAX_RETRIES` (default `0`) resilience knobs, documented in the MCP block.
  * **Unit test (repo root):** `tests/mcp-infra.test.mjs` — pure, in-isolation (no DB, no network, no
    Next runtime). Proves `authorize` returns `[]`/empty for a user with no grants, skips the query for
    an empty user id, **fails closed on a query error**, and returns exactly the granted servers when
    grants exist (via a fake PostgREST builder); and that `wrap()` converts a throw → `reason:'error'`,
    a connection failure → `reason:'offline'`, and a timeout → `reason:'timeout'` (aborting the wrapped
    call) while passing a successful result straight through. Added the `test:mcp` script to the root
    `package.json`.
  * **Verified:** `node --conditions=react-server tests/mcp-infra.test.mjs` → **ALL MCP-INFRA
    ASSERTIONS PASSED** (9 assertion groups). `pnpm lint` clean (exit 0); `pnpm build` compiled all
    routes and TypeScript passed with the four new modules in the tree.
* **Issues faced:**
  * **`server-only` throws under plain Node.** The MCP modules `import 'server-only'`, whose package
    resolves to a throwing `index.js` on the `default` export condition and to an empty marker only
    under the `react-server` condition. The root unit test therefore runs with
    `node --conditions=react-server` so the import is a no-op; no new dependency was needed (Node
    resolves `server-only` from `jarvis-app/node_modules`).
  * **Cross-package `.ts` import from the root test.** Node 24's built-in type stripping + ES-module
    syntax detection lets the `.mjs` test import the app's `.ts` sources directly; the only runtime
    imports in the tested modules are `server-only` (all other imports are `import type`, fully elided
    on strip). Node prints a one-line `MODULE_TYPELESS_PACKAGE_JSON` performance warning (harmless) —
    left as-is rather than adding `"type": "module"` to `jarvis-app/package.json` (which could affect
    Next.js config-file resolution).
* **Deviations:**
  * **Dependency injection over module-level clients.** `registry.ts`/`authorize.ts` take the Supabase
    client as a parameter instead of importing a singleton, so the RBAC/registry logic is unit-testable
    without a live DB and always runs under the caller's RLS context. Not spelled out in the plan, but
    consistent with the fail-closed, testable-in-isolation intent of CP7.
  * **`withServerClient` helper added** alongside the plan's `connectServer`, to encode the §5.2
    "close on finish" rule as a `try/finally` so callers can't forget to close a transport.
  * **Tool-definition fingerprinting deferred.** §5.2 mentions `fingerprintTools`/`detectToolDrift`;
    the plan's CP7 "Do" list and unit-test scope cover only registry/authorize/client/resilience, and
    step 16 (CP-later) tracks the drift check — kept out of CP7 to match the stated scope.

---

### Checkpoint 8: SearXNG service
* **What was built:**
  * `supabase/docker-compose.yml` — added the `searxng` service (`jarvis-searxng`, image
    `searxng/searxng:2026.7.10-4abac08de`) to the existing central stack so it shares the default
    compose network and is reachable in-cluster as `http://searxng:8080` (the value already seeded in
    `SEARXNG_URL`). The host port is bound to **loopback only** (`127.0.0.1:${SEARXNG_PORT_HOST:-8080}:8080`)
    so it is never exposed on the LAN/public network while still allowing the CP8 `localhost` verify.
    Hardening: `cap_drop: [ALL]` + minimal `cap_add` (`CHOWN`/`SETGID`/`SETUID`), a `/healthz`
    healthcheck (`start_period: 20s`), and capped json-file logging. Config is bind-mounted from
    `./searxng:/etc/searxng:rw`.
  * `supabase/searxng/settings.yml.example` — committed template: `use_default_settings: true` (loads
    SearXNG defaults, overrides only what Jarvis needs), a placeholder `server.secret_key`, private-
    instance flags (`limiter: false`, `public_instance: false`, `enable_metrics: false`), and
    `search.formats: [html, json]` to enable JSON output (§9.2).
  * `supabase/searxng/settings.yml` — **git-ignored** local copy with a freshly generated 64-char hex
    `secret_key` (`node -e "crypto.randomBytes(32).toString('hex')"`).
  * `supabase/.gitignore` — added `searxng/settings.yml` so the real secret is never committed (the
    `.example` stays tracked), matching the stack's `.env`/`.env.example` convention.
  * `supabase/.env.example` + `.env` — added `SEARXNG_PORT_HOST=8080` (loopback host port).
  * **Verified:** `docker compose up -d searxng` pulled the pinned image and started the container;
    `docker compose ps` → **Up (healthy)**; `curl.exe "http://localhost:8080/search?q=model+context+protocol&format=json"`
    returned a JSON body with a **`results` array (36 results)**, first title
    *"What is the Model Context Protocol (MCP)?"*. Confirmed `git check-ignore` matches
    `supabase/searxng/settings.yml` (secret ignored; only `settings.yml.example` will be staged).
* **Issues faced:**
  * **Tag selection.** SearXNG ships rolling, date-stamped tags (no semver). Queried Docker Hub and
    pinned `2026.7.10-4abac08de` (a settled previous-day build) rather than `latest` for reproducibility.
  * **Benign startup log noise (not errors in our path):** the image now runs on **granian** (not
    uWSGI), so the `UWSGI_WORKERS`/`UWSGI_THREADS` env are ignored (left in as harmless forward-compat);
    `ahmia`/`torch` engines fail to register (they need a Tor proxy we don't run); a `limiter.toml`
    "missing config" warning appears because the bot limiter is intentionally disabled; and an
    `X-Forwarded-For nor X-Real-IP header is set` warning is expected for direct localhost calls. None
    affect JSON search, which returned results.
* **Deviations:**
  * **Loopback host-port binding instead of fully internal-only.** The specs (§9.2 / §5.7) describe
    SearXNG as internal-network-only, but CP8's own verify uses `http://localhost:8080`. Binding to
    `127.0.0.1:8080` satisfies both — the port is not exposed publicly/on the LAN, only to the local
    host. CP12 hardening can drop the host port entirely once the web-search MCP server (CP9) reaches
    SearXNG purely over the internal network.
  * **`settings.yml` git-ignored with a committed `.example`** (a generated `secret_key` is a secret),
    consistent with the CP1 `.env` handling — rather than committing a real secret inline.
  * **`use_default_settings: true` overlay** (only override secret/private-flags/formats) instead of a
    full hand-authored `settings.yml`, so upstream engine/UI defaults keep working across image upgrades.


### Checkpoint 9: Web Search MCP server (SearXNG + Playwright)

* **What was built:** A standalone, containerized Web Search MCP server under
  `mcp-servers/web-search/`, exposed over **Streamable HTTP at `:3010/mcp`**, plus its **own
  Postgres** (operational state only) and two new compose services.
  * **Source (TypeScript, run directly via `tsx` — no build step):**
    * `src/config.ts` — env-driven config (SEARXNG_URL, DATABASE_URL, PORT, SEARCH_MAX_RESULTS,
      FETCH_MAX_CHARS, FETCH_TIMEOUT_MS) with safe compose defaults.
    * `src/ssrf.ts` — `assertPublicHttpUrl()`: http/https only, no URL credentials, blocks IPv4/IPv6
      private/loopback/link-local/metadata (incl. `169.254.169.254`) and `localhost`/`.internal`;
      resolves the hostname and rejects if ANY resolved IP is non-public (anti DNS-rebinding);
      re-validates the final URL after redirects.
    * `src/searxng.ts` — `searchWeb()` calls `${SEARXNG_URL}/search?...&format=json`, maps to compact
      `{ title, url, snippet }`, capped by caller `max_results` and server `SEARCH_MAX_RESULTS`.
    * `src/fetch.ts` — `fetchPageContent()`: SSRF check → best-effort cache read → Playwright
      (shared headless Chromium) render → JSDOM+Readability extraction → Turndown → Markdown, capped
      to `FETCH_MAX_CHARS`, best-effort cache write; returns the requested `url`.
    * `src/db.ts` — best-effort pg Pool helpers (`getCachedPage`/`putCachedPage`/`auditSearch`); every
      call is try/catch so the server runs fully even if the DB is down.
    * `src/server.ts` — `createMcpServer()` registers `search_web` + `fetch_page_content` with precise
      zod schemas/descriptions; SearXNG/scrape failures return a **structured `unavailable` result**
      (isError) rather than throwing; SSRF hits return a `status: 'error'`/`blocked` result.
    * `src/index.ts` — Express app with session-based `/mcp` (POST init mints a
      `StreamableHTTPServerTransport` keyed by `mcp-session-id`; GET/DELETE reuse it), `/healthz`, and
      SIGTERM/SIGINT cleanup (close transports + browser + pool).
  * **State migration:** `migrations/0001_state.sql` (`fetch_cache` 24h-TTL + `search_audit`),
    auto-applied on first DB boot via `docker-entrypoint-initdb.d`.
  * **Packaging:** `package.json` (type=module, `start`=`tsx src/index.ts`), `tsconfig.json`,
    `pnpm-workspace.yaml` (`allowBuilds: esbuild`), `Dockerfile` (base
    `mcr.microsoft.com/playwright:v1.61.1-noble` — browsers preinstalled), `.dockerignore`,
    `.env.example`.
  * **Compose:** added `web-search-db` (postgres:17-alpine, initdb mounts the state migration,
    `pg_isready` healthcheck) and `mcp-websearch` (build context `../mcp-servers/web-search`,
    depends_on both healthy, host port **loopback-only** `127.0.0.1:${WEB_SEARCH_MCP_PORT_HOST:-3010}`,
    node `/healthz` healthcheck); added `web-search-db-data` volume and `WEB_SEARCH_DB_PASSWORD` /
    `WEB_SEARCH_MCP_PORT_HOST` to `supabase/.env(.example)`.
  * **Test:** `test/mcp-connection.test.mjs` (verbatim from the plan).
* **Verified:** `pnpm install` exit 0 and `tsc --noEmit` clean; `docker compose up -d --build
  web-search-db mcp-websearch searxng` → all containers **Up (healthy)**, server logs
  *"MCP server listening on :3010/mcp"*; `node mcp-servers/web-search/test/mcp-connection.test.mjs` →
  **ALL MCP-CONNECTION ASSERTIONS PASSED** (handshake + two tools; `search_web` returned 3 snippets,
  no bodies; `fetch_page_content` returned clean Markdown with no raw HTML tags; SSRF target
  `169.254.169.254` refused; dead-endpoint offline path raised a catchable error).
* **Issues faced:**
  * **pnpm 11 ignored-build hard error.** `tsx` pulls in `esbuild`, whose install script pnpm 11
    refuses to run non-interactively (`ERR_PNPM_IGNORED_BUILDS`, exit 1). Fixed with a package-local
    `pnpm-workspace.yaml` using this repo's working `allowBuilds: { esbuild: true }` syntax
    (`onlyBuiltDependencies`/`ignoredBuiltDependencies` were NOT honored here). The Dockerfile must
    `COPY pnpm-workspace.yaml` for the setting to apply inside the image (first build failed without it).
  * **`pnpm approve-builds` side effect.** An earlier interactive attempt appended a second
    `allowBuilds:` block, causing a "duplicated mapping key" YAML error; rewrote the file cleanly.
* **Deviations:**
  * **Run TypeScript directly via `tsx`** (no `tsc` build/`dist`) — simplest robust path for this local
    sovereign server; avoids NodeNext `.js`-extension friction. `tsc --noEmit` still gates types.
  * **Loopback host-port binding** for `mcp-websearch` (`127.0.0.1:3010`), mirroring the CP8 SearXNG
    decision — not LAN/public exposed; CP12 can drop the host port once the Next.js host reaches it
    over the internal network only.

---

### Checkpoint 10: Register web-search + wire into the Host
* **What was built:**
  * `supabase/migrations/0004_seed_web_search.sql` — idempotent seed that (1) auto-registers the
    web-search server in `public.tools` (`name='Web Search'`,
    `endpoint_url='http://mcp-websearch:3010/mcp'`, `root_folder_path='web://searxng'`, plus a
    data-manifest `description` telling the LLM to use it as a fallback), guarded by
    `WHERE NOT EXISTS (… name='Web Search')`; then (2) calls the existing
    `public.grant_default_tools_to_admins()` so any admin promoted *before* this migration is granted
    the tool (future admins are covered by the `on_user_role_admin` trigger from CP3/0003).
  * `jarvis-app/lib/mcp/tools.ts` (new) — `gatherAuthorizedTools(supabase, userId)`: discovers active
    servers (`loadActiveServers`), RBAC-filters them (`authorizeServers`, fail-closed → zero tools),
    connects each granted server over Streamable HTTP (`connectServer`), calls `client.tools()`, and
    merges the tool surface. Each tool's `execute` is re-wrapped with `wrap()` (CP7 resilience) so a
    slow/throwing call degrades to a controlled `{ status:'unavailable' }` result the model can read.
    A server that is unreachable **at connect** is skipped (logged), not fatal. Returns the merged
    `tools` plus an **idempotent** `close()` that `Promise.allSettled`-closes every client.
  * `jarvis-app/app/api/chat/route.ts` — after the `verifyAal2()` gate, reads `userId` from
    `claims.sub`, calls `gatherAuthorizedTools` (registry/RBAC failure degrades to zero tools rather
    than denying chat — fail-closed without denial-of-service), then `streamText` is given the tool
    surface **only when non-empty** with `stopWhen: stepCountIs(5)` (allows
    `search_web → fetch_page_content → answer`). Clients are closed in `onFinish`, in `streamText`'s
    `onError`, and in the setup `catch` (all idempotent) so no transport leaks. New system prompt:
    *prefer local knowledge; web search as fallback; cite source URLs; if a tool reports "unavailable"
    say search is offline and never fabricate.*
* **Verified:**
  * `pnpm exec tsc --noEmit` clean; `pnpm lint` exit 0; `pnpm build` succeeds (route `/api/chat`
    compiled, TypeScript finished, 9/9 static pages).
  * Migration applied via `docker exec -i jarvis-db psql …` → `INSERT 0 1` + grant function ran;
    `public.tools` now has the **Web Search** row (`is_active=t`).
  * **RBAC / default grant:** `UPDATE public.users SET role='admin' WHERE email='admin@jarvis.local'`
    → the `on_user_role_admin` trigger auto-inserted the grant; `user_tool_access` join shows
    `admin@jarvis.local → Web Search`. The other user (role `user`) has **zero** grants (least
    privilege gate confirmed at the data layer).
  * `node mcp-servers/web-search/test/mcp-connection.test.mjs` → **ALL MCP-CONNECTION ASSERTIONS
    PASSED** (server + both tools reachable).
* **Issues faced:** None.
* **Deviations:**
  * **Live chat behaviors left as manual verify steps.** The three end-to-end checks in the plan
    (admin actually calls `search_web`/`fetch_page_content`; a non-admin gets no web tool;
    `docker compose stop searxng` mid-chat → reply says the tool is offline) require an interactive
    browser MFA (`aal2`) session and a live model tool-call, so they are the user's manual steps. The
    deterministic layers underneath them — registry seed, RBAC grant/deny, tool reachability, and the
    offline path (the MCP server already returns a structured "unavailable" payload when SearXNG is
    down, and the host `wrap()` + connect-skip covers a downed server) — are all verified above.
  * **Promoted `admin@jarvis.local` to `admin` during verification** (the plan's "promote your user
    in Studio" step), leaving the stack primed for the manual browser test. No app env changes were
    needed — `MCP_TOOL_TIMEOUT_MS`/`MCP_MAX_RETRIES` already exist from CP7.
---

### Checkpoint 11: Admin dashboard
* **What was built:**
  * `jarvis-app/lib/auth/guards.ts` — added `requireAdmin()` on top of `requireAal2()`. It reads the
    caller's `public.users.role` through the **cookie-bound server client under RLS** (a user may read
    only their own row at `aal2`), so the check reflects the live DB, not just JWT claims. Fail-closed:
    a missing `sub`, a read error, or any non-`admin` role redirects (`/login` or `/chat`). Returns
    `{ supabase, claims, userId }`.
  * `jarvis-app/app/(admin)/layout.tsx` (new) — admin-only shell in a new `(admin)` route group.
    Calls `requireAdmin()` (non-admins bounce to `/chat` before any admin page renders) and renders a
    nav (Jarvis/Users/Tools + email + a server-action Sign out).
  * `jarvis-app/app/(admin)/admin/actions.ts` (new) — three `'use server'` actions, each of which
    **re-verifies** `requireAdmin()` before using the server-only service-role client (the page guard
    is never trusted alone): `setUserRole` (promote/demote; **self-demotion lockout guard**; promotion
    fires the CP3 grant trigger), `setToolActive` (`public.tools.is_active`), and `setToolAccess`
    (the binary RBAC switch — upsert/delete on `public.user_tool_access`). Each `revalidatePath`s the
    affected admin route.
  * `jarvis-app/app/(admin)/admin/users/page.tsx` (new) — lists every identity (service-role read),
    shows role, and offers a promote/demote form per user (the caller's own admin row shows "You"
    instead of a demote button).
  * `jarvis-app/app/(admin)/admin/tools/page.tsx` (new) — two sections: the **MCP registry**
    (activate/deactivate each server) and a **per-user access matrix** (users × tools) whose On/Off
    cell posts `setToolAccess`. Because `/api/chat` re-authorizes on every request, a toggle here
    changes the user's tools on their next message.
  * `jarvis-app/app/(app)/layout.tsx` — the chat shell now reads the caller's role (own-row RLS read)
    and shows an **Admin** nav link only to admins, for discoverability.
* **Verified:**
  * `pnpm exec tsc --noEmit` clean; `pnpm lint` exit 0; `pnpm build` succeeds — both `/admin/users`
    and `/admin/tools` compile as dynamic (`ƒ`) routes.
  * **Route guard (unauthenticated):** `curl` to `/admin/users` and `/admin/tools` → `307` redirect
    to `/login` (the `proxy` protects them; `/admin` is not a public path).
  * **Toggle-affects-chat proven programmatically** (no browser needed): a throwaway script drove a
    real `aal2` TOTP session (like the CP5 test) and ran the **actual host code** — `loadActiveServers`
    + `authorizeServers` from `lib/mcp/*`, i.e. exactly what `/api/chat` runs. A fresh non-admin had
    `[]` tools; a service-role grant (what `setToolAccess(grant)` does) made **Web Search** appear; a
    service-role delete (`setToolAccess(revoke)`) removed it immediately; re-grant restored it. Also
    confirmed: the non-admin's `role='user'` (so `requireAdmin()` redirects `/admin/*` → `/chat`), and
    a user **cannot self-grant** (RLS blocks the insert; only the service-role admin path can). Script
    was removed after the run.
* **Issues faced:** None. (Terminal gotcha reconfirmed: the async terminal opens at the workspace
  root and strips a leading `cd`; ran the dev server with `pnpm -C jarvis-app dev` instead.)
* **Deviations:**
  * **Full-UI browser click-through still optional.** The RBAC data path (the substance of the plan's
    Verify) is proven programmatically above via a real `aal2` session against the live host code; only
    the visual click-through of the dashboard + a live model tool-call remain as an optional manual
    sanity check.
  * **Added a conditional "Admin" nav link** in the `(app)` chat shell (not explicitly in the plan) so
    admins can discover `/admin/*` without typing the URL. Shown only when the own-row role read
    returns `admin`.
  * **Scope kept lean on the Users page:** implemented role management (the core RBAC action);
    "view enrolled factors" / "deactivate" from §8's fuller wish-list were not built, as they are
    outside CP11's Verify (the tool toggle + admin gating) and add GoTrue-admin surface area better
    suited to CP12 hardening.

---

### Checkpoint 12: Hardening, security review & README
* **What was built:** A hardening/security-review pass over the whole Phase-1 stack, one code change,
  and a rewritten root README. This was primarily an audit — most of the checklist was already
  satisfied by earlier checkpoints, so the review confirms each item against the actual code rather
  than re-implementing it.
  * **Code change — `mcp-servers/web-search/src/index.ts`:** wrapped the three
    `transport.handleRequest(...)` `await`s (the `POST /mcp` init/message path and the shared
    GET/DELETE `handleSessionRequest`) in `try/catch`. An unexpected transport error is now logged
    server-side and answered with a controlled JSON-RPC `-32603` / `500` (guarded by
    `res.headersSent`) instead of surfacing as an unhandled Express error with a raw stack trace
    (§12: *no raw stack traces*). This was the only unguarded external `await` found in the review.
  * **Documentation restructure.** The clone-to-running guide was moved from `docs/getting-started.md`
    to the **repo root** (`getting-started.md`) via `git mv` (its internal `../` links were rewritten
    to root-relative), and the run-the-tests commands (`pnpm run test:auth` / `test:mcp` + the
    web-search `mcp-connection` test) were consolidated into it as a new "Run the tests" section. The
    root `README.md` was rewritten from its "planning complete" stub into a **code-free overview** — a
    docs table, a short prose **Getting started** section that links the root guide (no duplicated
    commands), a **Security posture** summary, and an updated **Status** (Phase 1 complete). All setup
    and test commands now live solely in `getting-started.md`.
* **Security-review checklist (each verified against the code):**
  * **Fail-closed auth/RBAC — confirmed.** `verifyAal2()`/`requireAal2()`/`requireAdmin()` all deny on
    any missing session, error, or sub-`aal2`/non-admin state; `/api/chat` returns `401` without a
    verified `aal2` session; `authorizedToolIds` returns an **empty set** on missing id/query
    error/no rows, so an unconfigured user gets zero tools. `proxy.ts` protects everything outside the
    small `PUBLIC_PATHS` allowlist. No default-open branch found.
  * **Per-tool result/size caps — confirmed.** `search_web` is capped by both the caller's
    `max_results` and the server `SEARCH_MAX_RESULTS`; `fetch_page_content` truncates markdown to
    `FETCH_MAX_CHARS` (with a `…[truncated]` marker) and bounds navigation with `FETCH_TIMEOUT_MS`.
  * **SSRF blocklist — confirmed & tested.** `assertPublicHttpUrl()` allows only `http`/`https`,
    rejects URL credentials, blocks IPv4/IPv6 private/loopback/link-local/CGNAT/metadata/reserved
    ranges, resolves the host and rejects if **any** resolved IP is non-public (anti DNS-rebinding),
    and re-validates the final URL after redirects. The live test asserts the SSRF target is refused.
  * **§5.4 text-only / catalog-only media rule — honored at the spec boundary.** Phase 1 ships no
    local file-ingestion MCP server (only the web-search server), so there is no ingestion pipeline to
    embed or catalogue media yet; the extraction deps (`mammoth`, `xlsx`) are already installed for the
    future ingestion server. Nothing in the current code interprets non-text media. (Noted as a
    Phase-1 boundary, not a gap.)
  * **§12 error-handling pass — confirmed.** Every external `await` is wrapped: `/api/chat` catches
    tool discovery, guardrail/stream setup, and stream errors and streams a friendly message (never a
    stack trace); MCP calls go through `wrap()` → controlled `unavailable` status; the web-search
    tools convert SearXNG/scrape/SSRF failures into structured results; `db.ts` is best-effort;
    `index.ts` now guards the transport handlers (above).
  * **Secrets server-only — verified in the built bundle.** `SUPABASE_SERVICE_ROLE_KEY` and
    `OPENROUTER_API_KEY` were grepped against `.next/static` after a production build — **neither is
    present** in the client bundle (service-role key lives only in `lib/supabase/admin.ts`, which
    `import 'server-only'`s).
  * **`.env.example` for all three packages — confirmed present & complete:**
    `jarvis-app/.env.example`, `supabase/.env.example`, `mcp-servers/web-search/.env.example`.
* **Verified:**
  * `pnpm exec tsc --noEmit` clean (web-search); `pnpm build` (Host) succeeds — all routes compile,
    `/admin/*` + `/api/chat` + `/chat` dynamic, statics prerendered; `pnpm lint` exit 0.
  * `pnpm run test:auth` → **ALL AUTH-FLOW ASSERTIONS PASSED** (session → aal1 → RLS-blocked →
    TOTP enroll → aal2 → RLS self-read). `pnpm run test:mcp` → **ALL MCP-INFRA ASSERTIONS PASSED**
    (fail-closed authorize + resilience classification). `node
    mcp-servers/web-search/test/mcp-connection.test.mjs` → **ALL MCP-CONNECTION ASSERTIONS PASSED**
    (handshake + two tools, snippet-only search, clean markdown, **SSRF refused**, offline path).
  * Client-bundle secret grep: **OK — service-role and OpenRouter keys not present in `.next/static`.**
* **Issues faced:** None. The build/lint/tests were green on the first run after the two edits.
* **Deviations:**
  * **Single code change only.** CP0–CP11 already implemented fail-closed authz, result caps, SSRF
    hardening, resilience wrapping, and the three `.env.example` files, so CP12 was mostly a
    verification pass; the only hardening code delta is the web-search transport `try/catch`.
  * **§5.4 media rule is a spec-level pass, not an enforced code path,** because Phase 1 has no local
    ingestion server yet (see above) — the enforcement lands with the future knowledge-ingestion MCP
    server.
  * **Loopback host ports left in place.** CP8/CP9 noted CP12 *could* drop the SearXNG (8080) and
    web-search MCP (3010) host ports for fully-internal networking. They are already bound to
    `127.0.0.1` only (never LAN/public) and the repo tests reach them over localhost, so the ports
    were kept to preserve the documented verify path; tightening to compose-network-only is a safe,
    optional follow-up with no code impact.

### Checkpoint 12 (follow-up): Chat error-handling hardening
* **Trigger.** Disabling a user's only MCP tool (Web Search) and then asking Jarvis to search threw
  `AI_NoSuchToolError: Model tried to call unavailable tool 'search_web'. No tools are available.`
  and the chat UI never updated. Root cause: the system prompt *always* told the model to call
  `search_web` / `fetch_page_content`, so with a zero-tool surface the model still emitted a tool
  call the SDK could not resolve, and the client only rendered a hardcoded generic error string.
* **What was mitigated (per the graceful-error-handling checklist):**
  * **Fail-soft MCP tool calls (container crashes) — checklist #1.** Already enforced by
    `lib/mcp/resilience.ts` `wrap()`: `ECONNREFUSED`/`ECONNRESET`/`ENOTFOUND`/`fetch failed` etc. are
    caught and returned as a structured `{ status: 'unavailable', tool, reason }` the model reads
    instead of a throw. **Enriched** the payload with a human-readable `message`
    (e.g. *"The \"search_web\" server is currently offline or unreachable."*) so the LLM can apologize
    verbatim without decoding a machine `reason`.
  * **Strict tool timeouts (hanging servers) — checklist #2.** Already enforced: `wrap()` races each
    call against an `AbortController` timeout (`MCP_TOOL_TIMEOUT_MS`, default 10 s), aborts the
    in-flight call, and returns `reason: 'timeout'`. Unit test *"wrap() aborts the wrapped call on
    timeout"* covers it.
  * **OpenRouter API errors (rate limits & ZDR) — checklist #3.** `app/api/chat/route.ts` gained
    `toFriendlyMessage(error)`, which maps upstream failures to plain-language sentences: **429 /
    "rate limit"** → *"rate-limited … wait a moment"*; **500/502/503 / "overloaded"** → *"temporarily
    overloaded"*; **404 / "no endpoints" / ZDR routing failure** → *"No privacy-compliant AI endpoint
    is available …"*. `toUIMessageStreamResponse({ onError })` now returns this friendly string
    (still logging the raw error server-side only — no stack traces to the client, §12), and
    `app/(app)/chat/page.tsx` now renders `error.message` instead of a fixed generic line, so the toast
    is human-readable.
  * **Zod schema validation failures — checklist #4.** Added `repairToolCall` (via
    `makeRepairToolCall`) to `streamText`. On `InvalidToolInputError` it calls `generateObject` against
    the tool's own JSON Schema to re-derive valid arguments and lets the model autonomously retry
    within the existing `stopWhen: stepCountIs(5)` loop; on `NoSuchToolError` (a tool the user is no
    longer authorized for) it returns `null`, so the SDK surfaces the error to the model as a
    `tool-error` **result** rather than crashing the stream. Repair is best-effort — if the fixer model
    itself fails it falls back to surfacing the original validation error.
  * **Root fix for the reported crash — conditional system prompt.** The prompt was split into
    `BASE_SYSTEM_PROMPT` + a turn-specific addendum: `WEB_SEARCH_GUIDANCE` only when the user actually
    has tools this turn, and `NO_TOOLS_GUIDANCE` ("You have NO external tools available this turn … do
    NOT attempt to call any tool …") when the surface is empty. The model is therefore never told to
    call a tool it does not have, which is what removes the `AI_NoSuchToolError` at the source.
  * **Resource cleanup on stream interruptions — checklist #5.** `streamText` now receives
    `abortSignal: req.signal` so a closed browser tab aborts generation promptly, and an `onAbort`
    callback closes the MCP transports alongside the existing `onFinish` / `onError` paths.
    `toolBundle.close()` is idempotent (guarded flag + `Promise.allSettled`), so overlapping callbacks
    never double-close and no MCP connection is leaked.
* **Verified:** `pnpm exec tsc --noEmit` clean; `pnpm lint` exit 0 (only pre-existing `markdown.tsx`
  `node` warnings); `pnpm build` succeeds (all routes compile, `/api/chat` dynamic); `pnpm run
  test:mcp` → **ALL MCP-INFRA ASSERTIONS PASSED** (resilience classification incl. offline/timeout/
  abort still green after adding the `message` field).

### Checkpoint 12 (follow-up 2): Live streaming + reasoning ("thoughts") panel
* **Problem.** The chat model (default `google/gemini-3-flash-preview`) is reasoning-capable: a
  chunk of the generation is reasoning tokens. Those tokens were sent to the client (`sendReasoning`
  defaults to `true`) but the UI only rendered `text` parts, so the user stared at a blank screen
  through the reasoning phase and then the answer appeared "all at once" — reading as *no
  streaming*.
* **What was built:**
  * **Reasoning is requested from OpenRouter.** `lib/ai/provider.ts` `chatModel()` now sends
    `extraBody: { reasoning: { enabled: true } }`. `extraBody` is used (rather than the typed
    `reasoning` field) because the provider's TS type forces `effort`/`max_tokens`, whereas the
    minimal `{ enabled: true }` form requests reasoning **without** pinning a thinking-token budget.
  * **Reasoning is streamed to the UI.** `app/api/chat/route.ts` `toUIMessageStreamResponse({
    sendReasoning: true })` (explicit) keeps the reasoning parts flowing to the client.
  * **Smooth typewriter streaming.** Added `experimental_transform: smoothStream({ chunking: 'word'
    })` to `streamText`. The upstream endpoint delivered reasoning in a few coarse chunks (probe: one
    190-char reasoning delta); `smoothStream` re-chunks **both text and reasoning** word-by-word (~10 ms
    cadence) so the answer and the thoughts render as a steady live stream instead of popping in.
  * **Gemini-style foldable "thoughts" bar.** `app/(app)/chat/page.tsx` adds a `ReasoningPanel`
    (lucide `Sparkles` + `ChevronDown`) above each assistant turn. It **auto-expands while the model is
    actively reasoning** (`state === 'streaming'` → shows the thoughts streaming in with a pulsing
    icon + "Thinking…") and **auto-collapses to "Show thinking" once done**, while still being
    user-toggleable (`open = userToggled ?? streaming`). Reasoning text is collected via a new
    `reasoningOf(message)` helper; the answer bubble is hidden while a turn is still only thinking, and
    a small three-dot bounce indicator covers the brief pre-first-token gap.
* **Verified:** `pnpm exec tsc --noEmit` clean; `pnpm build` succeeds. A throwaway server-side probe
  (`streamText` + the real provider, run under `--conditions=react-server`, then deleted) confirmed the
  live behaviour: with `smoothStream` the model emitted **48 reasoning deltas + 17 text deltas**,
  reasoning streamed **before** the answer (first reasoning ≈1.7 s, first text ≈2.5 s) — i.e. thoughts
  now stream into the collapsible panel and the answer types out smoothly.
* **Deviations:** none — additive UI + streaming config; no DB, API-contract, or auth change. The
  Copy button still copies only the answer text (`textOf`), never the reasoning.
* **Deviations:** none — the changes are additive guardrails; no public API or DB change.

---

### Checkpoint 13: Admin dashboard, auth & user management (SMTP + real-time health)
* **What was built:** A full pass over the admin dashboard, invite/removal/password-reset flows, and
  live MCP health pinging. Everything configurable is **env-driven** — no hard-coded URLs, ports, SMTP
  credentials, health paths, or organization name.
  * **Env, SMTP & docs (§1):**
    * `supabase/docker-compose.yml` — GoTrue now takes an external SMTP relay (Resend):
      `GOTRUE_SMTP_HOST/PORT/USER/PASS`, `GOTRUE_SMTP_ADMIN_EMAIL=${SMTP_SENDER_EMAIL}`,
      `GOTRUE_SMTP_SENDER_NAME=${ORGANIZATION_NAME} Jarvis`, plus explicit `GOTRUE_MAILER_URLPATHS_*`
      (invite/recovery/confirmation/email-change all `/auth/v1/verify`, so GoTrue verifies server-side
      then redirects to the Host `SITE_URL`).
    * `supabase/.env.example` + `supabase/.env` — added `ORGANIZATION_NAME=local` (with a branding
      comment), and the `SMTP_HOST/PORT/USER/PASS/SMTP_SENDER_EMAIL` block (Resend defaults).
    * `jarvis-app/.env.example` + `.env.local` — added `SITE_URL`, `ORGANIZATION_NAME`, the same
      `SMTP_*` block (for the custom removal email), and MCP health knobs `MCP_HEALTH_PATH=/healthz` /
      `MCP_HEALTH_TIMEOUT_MS`.
    * `getting-started.md` — new §2.6 "Configure Resend" (free tier, credentials in both env files,
      `docker compose up -d auth`), a §7 "Using the admin dashboard" walkthrough, env-list updates in
      §3.1 (SITE_URL/ORGANIZATION_NAME/SMTP), and a "no hard-coded config" note. Tests renumbered to §8.
  * **Live MCP health pinging (§3):**
    * `jarvis-app/lib/mcp/health.ts` (new) — `healthUrlFor(endpoint)` derives the probe URL from a
      registered endpoint by swapping the path for `MCP_HEALTH_PATH` (default `/healthz`) and applying
      the same `MCP_HOST_LOOPBACK` rewrite as the registry; `pingActiveServers(supabase)` pings every
      `is_active` server in parallel (env-driven timeout) and returns `online`/`offline` — never throws.
    * `jarvis-app/app/api/admin/health/route.ts` (new) — admin-only (`verifyAdmin`, fail-closed `401`)
      JSON endpoint the dashboard polls; `force-dynamic` + `no-store` so status is always live.
    * `jarvis-app/lib/auth/guards.ts` — added `verifyAdmin()`, a **non-redirecting** admin check
      (returns `{ ok }`) for API routes, mirroring `verifyAal2()`.
    * `app/(admin)/admin/use-tool-health.tsx` (new, client) — `useToolHealth()` polls `/api/admin/health`
      every 8 s → live `toolId → status` map, plus a `HealthPill` (colored pulsing dot).
    * `app/(admin)/admin/tools/tools-registry.tsx` (new, client) + rewritten `tools/page.tsx` — the
      registry now renders per-server **Online/Offline** live status and an accessible activate toggle
      (`role="switch"`). Deactivation flips `is_active` only (global kill switch) and **never** deletes
      grants. The old per-user matrix was moved off this page (now per-user detail).
  * **User roster & quick actions (§4) + per-user config (§5):**
    * `app/(admin)/admin/users/users-roster.tsx` (new, client) + rewritten `users/page.tsx` — a polished
      roster (service-role read): avatar, role badge, granted-tool count, **Invite** panel (top),
      per-row **Promote/Demote** (self-demotion still blocked in the action) and **Remove** (JS confirm),
      and clickable rows → `/admin/users/[id]`.
    * `app/(admin)/admin/users/[id]/page.tsx` + `user-tools-matrix.tsx` (new) — the per-user tool matrix:
      every MCP server with its live health and a grant/revoke switch that writes
      `public.user_tool_access`.
  * **Admin server actions:** `app/(admin)/admin/actions.ts` — added `inviteUser` (Supabase
    `admin.inviteUserByEmail`, `redirectTo=${SITE_URL}/auth/update-password`), `removeUser` (sends the
    SMTP removal notice **before** `admin.deleteUser`; self-removal guarded), and `sendPasswordReset`
    (`resetPasswordForEmail` via the anon cookie client; enumeration-safe generic success). New
    `inviteUser`/`removeUser`/`sendPasswordReset` are `useActionState`-shaped (`ActionResult`). All still
    re-verify `requireAdmin()` first (except `sendPasswordReset`, which is public by design).
    `setToolAccess` now also revalidates `/admin/users/[id]`.
  * **Custom email:** `jarvis-app/lib/email/smtp.ts` (new) — `server-only` nodemailer transport (added
    `nodemailer` + `@types/nodemailer`); `sendRemovalEmail(to)` sends *"You have been removed from the
    ${ORGANIZATION_NAME} Jarvis AI system environment."* Best-effort (never throws; returns `{sent}`).
  * **Invite / forgot-password / MFA guardrail (§6, §7):**
    * `app/(auth)/auth/update-password/page.tsx` (new, client) — the invite **and** recovery landing:
      establishes the session from the URL-hash tokens (`setSession`, then scrubs the hash), lets the
      user set a password (`updateUser`), then routes to `/chat` where `requireAal2` forces
      `/mfa/enroll` (invite) or `/mfa` (recovery).
    * `app/(auth)/forgot-password/page.tsx` (new, client) — "Forgot password" page driving
      `sendPasswordReset`; a link was added to the login page.
    * `proxy.ts` — `PUBLIC_PATHS` gained `/forgot-password` (`/auth/*` already covers update-password).
    * Least privilege preserved: invited users are `role='user'` with **zero** grants until an admin
      grants tools in the matrix.
  * **Navigation:** `(admin)/layout.tsx` gained a **Dashboard** nav link; the `(app)` shell's Admin link
    now targets `/admin` (the new landing `app/(admin)/admin/page.tsx` — two polished count cards).
* **Verified:**
  * `pnpm exec tsc --noEmit` clean; `pnpm lint` → 0 errors (only the pre-existing `markdown.tsx` `node`
    warnings); `pnpm build` compiled all routes incl. new `/admin`, `/admin/users/[id]`,
    `/api/admin/health`, `/auth/update-password`, `/forgot-password`.
  * `docker compose config` valid with the new SMTP/ORG vars; `docker compose up -d auth` →
    `jarvis-auth Up (healthy)` with the SMTP env applied.
  * Health derivation confirmed live: `GET http://localhost:3010/healthz` → **200** (the URL
    `healthUrlFor` targets), so the dashboard reports the web-search server **Online**.
  * Route-guard smoke test (unauth, dev): `/forgot-password` → **200**, `/auth/update-password` →
    **200** (public); `/admin`, `/admin/users`, `/api/admin/health` → **307 → /login** (proxy). The
    route's own `verifyAdmin()` **401** governs authenticated-but-non-admin API calls (defense in depth).
* **Issues faced:**
  * `use-tool-health` initially had a `.ts` extension but contains JSX (`HealthPill`) — renamed to
    `.tsx`.
  * The forgot-password page's relative import to the admin actions module was off by one directory
    (`../` vs `../../` across the `(auth)`/`(admin)` route groups) — fixed.
* **Deviations:**
  * **Email link flow uses GoTrue's default server-side `/auth/v1/verify`** (implicit redirect with
    hash tokens) rather than a token-hash `/auth/confirm` route handler. For self-hosted GoTrue the
    email link's base is `API_EXTERNAL_URL` (Kong), not `SITE_URL`, so pointing `URLPaths` at an app
    route would break; instead GoTrue verifies then redirects to `${SITE_URL}/auth/update-password`,
    where the client establishes the session from the hash. All callback routing is still built
    exclusively from `SITE_URL` (server-side, in the actions).
  * **Custom removal email via nodemailer**, not GoTrue — the removal notice is not an auth template,
    so the Host sends it directly over the same SMTP relay (SMTP_* also present in `jarvis-app`).
  * **`sendPasswordReset` lives in the admin actions module** (imported by the public forgot-password
    page). It is a `'use server'` export that does not call `requireAdmin`; co-locating it avoids a new
    actions file. Server-only imports in that module are not bundled into the client.
  * **SMTP left unconfigured locally** (empty `SMTP_*`) — invites/resets/removals are ready but require
    the user to add real Resend credentials and `docker compose up -d auth`; the deterministic layers
    (guards, roster, health, RBAC writes) are verified above without live email.

### Checkpoint 13 (follow-up): Switch transactional email to Resend
* **What changed:** Swapped the transactional email provider from SMTP2GO to **Resend** (`smtp.resend.com`,
  port 587 / 465) for its free tier and developer experience. This is the **basic SMTP relay swap only** —
  the Resend Node SDK / React Email component integration is deferred to a later task.
* **Details:**
  * `supabase/.env.example` + `jarvis-app/.env.example` + `jarvis-app/.env.local` — updated the `SMTP_*`
    block and comments: `SMTP_HOST=smtp.resend.com`, `SMTP_USER=resend` (Resend's fixed SMTP username),
    `SMTP_PASS=<Resend API key>`. Ports 587 (STARTTLS) / 465 (implicit TLS).
  * `getting-started.md` — rewrote §2.6 ("Configure Resend for invites & resets"): create a free
    account at resend.com, generate an API key, verify a sending domain. Updated the heading-derived
    anchor (`#26-...-configure-resend-...`) and all internal links to it (§3.1 env list, §7 admin note).
  * Comments updated in `supabase/docker-compose.yml`, `jarvis-app/lib/email/smtp.ts`,
    `jarvis-app/app/(admin)/admin/actions.ts`, and `docs/supabase-description.md`.
  * **No code-logic change** — GoTrue (`GOTRUE_SMTP_*`) and nodemailer already read the relay entirely
    from environment variables; config remains strictly env-driven. A repo-wide scan confirms **zero**
    remaining SMTP2GO / SendPulse / Brevo references.

### Checkpoint 14: Zero-Email pivot — out-of-band provisioning (rip out SMTP)
* **Architectural pivot:** Jarvis is now an **air-gapped, Zero-Email** deployment. **All** transactional
  email (SMTP / GoTrue mailer / Resend / nodemailer) has been removed. Admins provision users and reset
  passwords **out-of-band**: each action mints a **one-time temporary password** shown to the admin once,
  shared over a secure channel (e.g. Slack). With `GOTRUE_MAILER_AUTOCONFIRM=true`, no SMTP server is
  required. Rationale: air-gapped/enterprise environments where outbound email is unavailable or
  undesirable, and where credential handoff is already a controlled human process.
* **1 — Rip out email infrastructure:**
  * `supabase/docker-compose.yml` — removed all `GOTRUE_SMTP_*`, `GOTRUE_SMTP_SENDER_NAME`, and
    `GOTRUE_MAILER_URLPATHS_*`; kept `GOTRUE_SITE_URL` + `GOTRUE_MAILER_AUTOCONFIRM=true` with an
    explanatory comment.
  * Env files — removed the `SMTP_*` blocks and unused `ORGANIZATION_NAME` from
    `jarvis-app/.env.example` + `.env.local` and `supabase/.env.example` + `.env`; dropped `SITE_URL`
    from the Host env (the app no longer builds callback links). Replaced with a "Zero-Email" note.
  * Dependencies — removed `resend` from `jarvis-app/package.json` (and lockfile); the earlier
    `nodemailer` transport (`lib/email/smtp.ts`) and its `sendRemovalEmail` were already gone. No email
    libraries remain.
* **2 — Database (`supabase/migrations/0005_requires_password_change.sql`):** idempotent `DO` block adds
  `public.users.requires_password_change boolean NOT NULL DEFAULT true`, then backfills **existing** users
  to `false` (they keep their passwords; only newly provisioned/reset accounts are forced). Regenerated
  `jarvis-app/supabase-types.ts` (re-encoded UTF-8, no BOM).
* **3 — Create User (replaces Invite):** `actions.ts` `createUser` uses
  `admin.auth.admin.createUser({ email, password: tempPassword, email_confirm: true, app_metadata: { requires_password_change: true } })`,
  then sets the DB flag. `generateTempPassword()` = `randomBytes(18).base64url + 'aA1!'`. The roster
  (`users-roster.tsx`) renames Invite→**Create user** and shows the new `TempPasswordDialog`
  (`temp-password-dialog.tsx`) — a copy-to-clipboard, shown-once modal. `removeUser` no longer emails.
* **4 — Reset Password (per-user detail page):** `actions.ts` `resetUserPassword` calls
  `admin.auth.admin.updateUserById(userId, { password: tempPassword, app_metadata: { requires_password_change: true } })`
  + sets the DB flag. New client component `users/[id]/reset-password.tsx` (JS-confirm + `TempPasswordDialog`)
  is mounted on the per-user page (per the user's decision to place it on the detail page, not the roster row).
* **5 — Forced password-change guard:**
  * New `app/(auth)/update-password/page.tsx` — **session-based** (no hash tokens): `completePasswordChange`
    updates the password with the user's **own** session, clears the flag in the DB **and** `app_metadata`,
    then `refreshSession()`; client routes to `/chat`.
  * `proxy.ts` — reads `app_metadata.requires_password_change` from the verified JWT claims (no DB call at
    `aal1`, which the `require_aal2` RLS policy would block) and force-redirects such users to
    `/update-password`, blocking **both** chat and MFA enrollment until done. `PUBLIC_PATHS` updated
    (`/forgot-password`, removed `/auth`).
  * `lib/auth/guards.ts` — `requireAal2` gained a defense-in-depth `requires_password_change` check.
  * Once the flag clears, users fall through to the existing `requireAal2` guard → TOTP enrollment/challenge.
  * `login/page.tsx` — routes temp-password users straight to `/update-password` (proxy enforces it too).
  * Deleted the obsolete email-callback route `app/(auth)/auth/update-password/`.
* **6 — Forgot password (Option B, admin-driven):** `app/(auth)/forgot-password/page.tsx` is now a static
  informational page directing users to contact an admin for a reset (no self-service, no reading GoTrue's
  internal TOTP secret). The login page's "Forgot password?" link points here.
* **Docs:** `getting-started.md` (§2.6 rewritten to "out-of-band / Zero-Email", §3.1 env list trimmed, §7
  admin walkthrough updated), `docs/supabase-description.md` (auth §4 + `public.users` schema), and
  `docs/jarvis-app-description.md` (file tree, proxy note, admin plan §8) all updated; all SMTP/Resend/
  invite/`/auth/update-password` references removed.
* **Verified:** `pnpm build` compiled all routes incl. `/update-password` + `/forgot-password` (old
  `/auth/update-password` gone); `tsc` clean; `pnpm lint` → 0 errors (only pre-existing `markdown.tsx`
  warnings); `docker compose -f supabase/docker-compose.yml config` valid; migration 0005 applied to
  `jarvis-db` (`DO`), `requires_password_change` present in regenerated types.
* **Design notes:** Reset **strips** the user's enrolled TOTP factor(s) via `admin.mfa.deleteFactor`, so a
  reset user restarts exactly like a newly created one — both land on `/mfa/enroll` after setting their
  password. This is **required**, not just tidiness: GoTrue refuses a password change at `aal1` when a
  verified factor exists (*"AAL2 session is required to update email or password when MFA is enabled"*),
  and the forced-change guard runs *before* the MFA challenge — leaving the factor in place deadlocks
  `/update-password`. An admin who forgets their **own** password recovers via manual DB alteration (set
  `requires_password_change=true`, delete their `auth.mfa_factors` row, reset the password via Studio),
  then flows through set-password + re-enroll like a new user.
* **Manual E2E test (verified in-browser):** created a throwaway `testuser@jarvis.local` via the admin API
  (mirroring `createUser`); temp-password login → forced `/update-password` → set password → `/mfa/enroll`
  (TOTP generated from the plaintext `auth.mfa_factors.secret`) → `/chat`; DB confirmed `requires_password_change`
  cleared in **both** the column and `app_metadata`. Then simulated a reset (new temp password + flag +
  factor delete) → re-login forced `/update-password` → set password → `/mfa/enroll` (re-enroll) → `/chat`.
  Forgot-password page renders the admin-contact guidance. Found & fixed the aal2 deadlock above during this test.
* **Follow-up fix — `0006_users_auth_fk_cascade.sql`:** manual testing also surfaced a **pre-existing** defect
  unrelated to Zero-Email: `public.users.id REFERENCES auth.users` (from `0001`) had no `ON DELETE` action, so
  the admin **Remove user** action (`admin.deleteUser` → GoTrue hard-deletes `auth.users`) failed with a FK
  violation (`users_id_fkey ... is still referenced`). Migration 0006 (idempotent DO-block) recreates the FK
  with `ON DELETE CASCADE` so deleting the auth identity cascades to `public.users` (and onward to
  `public.user_tool_access`, already cascading). Verified: create-then-delete via the admin API now removes
  both rows with no error.
* **Follow-up doc — admin lockout recovery runbook:** documented the last-admin escape hatch for when an
  admin forgets their password / loses their authenticator and no other admin can reset them. Added
  [getting-started.md](../getting-started.md) §2.7 "Admin lockout recovery (manual DB reset)" — a
  superuser SQL DO-block that mirrors the app's Reset password action (new bcrypt temp password via
  `extensions.crypt(..., gen_salt('bf'))`, strip `auth.mfa_factors` + `auth.mfa_challenges`, delete
  `auth.sessions`, and raise `requires_password_change` in both the `raw_app_meta_data` claim and the
  `public.users` column). The [forgot-password page](../jarvis-app/app/(auth)/forgot-password/page.tsx)
  now points admins at that runbook. **Verified end-to-end** against the live `admin@jarvis.local`
  (had a verified TOTP factor + 2 sessions): ran the block → DB showed claim `true`, 0 factors, 0
  sessions, `public.users.requires_password_change = true` (role `admin` preserved); then drove the
  browser: temp-password login → forced `/update-password` → set new password → `/mfa/enroll` →
  TOTP → `/chat` with the **Admin** link present; final DB state = claim `false`, 1 verified factor,
  role `admin`.
* **Follow-up feature — self vs. other password control on the per-user page:** the per-user admin
  page now branches on whether you're viewing your **own** account. A new `changeOwnPassword` server
  action (in [actions.ts](../jarvis-app/app/(admin)/admin/actions.ts)) lets an admin **simply change
  their own password** — it runs through the caller's OWN `aal2` session (`supabase.auth.updateUser`),
  so GoTrue allows it even with MFA enabled, and it issues **no** temp password, does **no** MFA
  reset, and sets **no** forced-change flag. The page
  ([users/[id]/page.tsx](<../jarvis-app/app/(admin)/admin/users/[id]/page.tsx>)) compares
  `requireAdmin().userId` to the viewed row and renders either `ChangeOwnPasswordControl` (self) or the
  existing `ResetPasswordControl` (other → one-time temp password shown once, factor stripped, forced
  re-onboarding). Also fixed a UX bug in `ResetPasswordControl`: re-clicking **Reset password** briefly
  flashed the *previous* temp password (the dialog re-showed stale `useActionState` state before the
  new result arrived) — gated the dialog on `!pending` so it stays hidden until the fresh password is
  ready. Also pointed locked-out admins at the §2.7 runbook from the forgot-password page. **Verified
  end-to-end** in the browser: self-change succeeded with the admin staying signed in (DB flag stayed
  `false`, factor untouched); resetting another user (`bob@jarvis.local`) showed a one-time password,
  the button reappeared after Done/refresh, and each subsequent click produced a distinct password
  (`m245…`, `zE7Y…`, `Kr-Y…`) with no stale flash after the fix.
* **Follow-up feature — Web Search enabled by default for all users (`0007_default_tool_access.sql`):**
  the RBAC model is a pure grant table (`public.user_tool_access`, presence == access, default deny).
  To make Web Search on-by-default without inverting that model, migration 0007 adds a per-tool
  `default_access boolean` flag, sets it `true` for `Web Search`, extends the `handle_new_user` trigger
  to auto-grant active default-access tools to every newly provisioned user (via a new
  `grant_default_tools_to_user(uuid)` SECURITY DEFINER function), and **backfills** all existing users.
  Because a grant is issued only once (at creation / backfill), an admin revoking a user's Web Search
  grant in the dashboard sticks — **enabled by default, unless explicitly disabled**. The `authorize.ts`
  gate is unchanged (still fail-closed / empty-on-error). Regenerated `supabase-types.ts` (new
  `default_access` column). **Verified:** flag shows `Web Search | default_access=t`; a throwaway
  non-admin (`carol@jarvis.local`) created via the admin API was auto-granted exactly `Web Search`
  through the trigger; existing `admin@jarvis.local` already had it. `tsc` + `eslint` clean.
* **Follow-up feature — per-user display name (`0008_users_name.sql`):** users now carry an immutable
  display **name**, set once by the admin at creation and shown in the app instead of the raw email.
  Migration 0008 adds a nullable `public.users.name text` (existing / raw-API rows have none → the app
  falls back to the email), enforces immutability with a `BEFORE UPDATE OF name` trigger
  (`enforce_name_immutable()` raises if a non-null name changes; the initial null→value assignment and
  any update that doesn't touch `name` pass through), and seeds the bootstrap `admin@jarvis.local` name
  to `Admin`. `createUser` ([actions.ts](../jarvis-app/app/(admin)/admin/actions.ts)) now reads a
  required `name` (1–60 chars) from the form and writes it alongside the forced-change flag in the
  post-create `update` (null→value, allowed by the trigger); the **Create user** panel
  ([users-roster.tsx](<../jarvis-app/app/(admin)/admin/users/users-roster.tsx>)) gained a required Name
  field (copy: *"The name is set now and cannot be changed later."*). The name is surfaced everywhere:
  the chat header ([`(app)/layout.tsx`](<../jarvis-app/app/(app)/layout.tsx>)) and admin header
  ([`(admin)/layout.tsx`](<../jarvis-app/app/(admin)/layout.tsx>)) render `name ?? email`; the roster
  shows the name as the primary label with the email as a subtitle; the per-user detail page heading
  shows the name. Jarvis addresses the user by name: `/api/chat`
  ([route.ts](../jarvis-app/app/api/chat/route.ts)) resolves the user's `name` (own-row RLS read at
  aal2) and appends *"The user's name is {name}; address them by their name when it feels natural."* to
  the system prompt (omitted when null). **Immutability** is enforced purely at the DB (no name-edit UI
  exists anywhere). Regenerated `supabase-types.ts` (new nullable `name` column). **Verified
  end-to-end** in the browser: after seeding, the chat header showed **Admin** (not the email) and
  Jarvis greeted *"Hello, Admin!"*; created **Ada Lovelace** (`ada@jarvis.local`) via the panel → name
  shown in the roster + temp password issued + Web Search auto-granted; the DB immutability trigger
  **rejected** a direct `UPDATE ... SET name='Hacker'` (`ERROR: public.users.name is immutable once
  set`). Test user removed afterward (clean single-admin state restored). `tsc` + `eslint` clean.
* **Follow-up feature — password-strength security check:** every place a **user chooses** a password
  now enforces a strength policy. New isomorphic module
  [lib/auth/password.ts](jarvis-app/lib/auth/password.ts) exports the single source of truth —
  `PASSWORD_RULES` (≥12 chars, lower, upper, digit, symbol), `validatePasswordStrength()` (authoritative,
  also rejects a single repeated character), and `scorePassword()` (Weak→Strong for the meter). The two
  server actions that accept a user-entered password — `completePasswordChange` (forced set-password on
  `/update-password`) and `changeOwnPassword` (admin's own change on the per-user page), both in
  [actions.ts](<jarvis-app/app/(admin)/admin/actions.ts>) — replaced the old
  `password.length < 8` check with `validatePasswordStrength()`, so the policy is enforced server-side
  regardless of the client. A new client component
  [components/password-strength.tsx](jarvis-app/components/password-strength.tsx) (`PasswordStrengthMeter`)
  renders a live four-segment bar + per-rule ✓/✗ checklist and is mounted in both forms
  ([update-password/page.tsx](<jarvis-app/app/(auth)/update-password/page.tsx>) and
  `ChangeOwnPasswordControl` in
  [reset-password.tsx](<jarvis-app/app/(admin)/admin/users/[id]/reset-password.tsx>)); the inputs'
  `minLength` was raised from 8 to `PASSWORD_MIN_LENGTH` (12). Admin-generated **temporary** passwords
  (`generateTempPassword()` = `randomBytes(18).base64url + 'aA1!'`, ~28 chars with all classes) already
  satisfy the policy, so no reset/create flow breaks. **Verified** in the browser: typing `abc` showed
  **Weak** with all five requirements unmet; `Str0ng!Passw0rd#2026` flipped to **Strong** with every
  requirement met. `tsc` + `eslint` clean.
* **Follow-up fix — clear session-only chat history on sign-out:** the chat history lives in the
  browser's `sessionStorage` (`jarvis.chat.messages`), but sign-out is a server action that only clears
  the auth cookies — so within the same tab the next user to sign in inherited the previous user's
  conversation. Centralized the key + a `clearChatHistory()` helper in a new isomorphic module
  [lib/chat-storage.ts](jarvis-app/lib/chat-storage.ts), added a client
  [components/sign-out-button.tsx](jarvis-app/components/sign-out-button.tsx) that wipes the history on
  click before invoking the existing server-action sign-out, and wired it into both the chat shell
  ([`(app)/layout.tsx`](<jarvis-app/app/(app)/layout.tsx>)) and admin shell
  ([`(admin)/layout.tsx`](<jarvis-app/app/(admin)/layout.tsx>)). The chat page
  ([`(app)/chat/page.tsx`](<jarvis-app/app/(app)/chat/page.tsx>)) now imports the shared
  `CHAT_STORAGE_KEY`/`clearChatHistory` (New Chat reuses the same helper). `tsc` + `eslint` clean
  (only the pre-existing `markdown.tsx` `node` warnings).

### Checkpoint 15: Scaffold `file-knowledge` server + pgvector DB + web file-explorer (Phase 2)

* **What was built:** the first Phase-2 MCP server, scaffolded end-to-end and booting green in the
  shared stack. New standalone pnpm package
  [mcp-servers/file-knowledge/](../mcp-servers/file-knowledge/) mirrors the proven web-search pattern:
  TypeScript run directly via `tsx` (no build step; `tsc --noEmit` gates types),
  [package.json](../mcp-servers/file-knowledge/package.json) (`@modelcontextprotocol/sdk`, `express`,
  `pg`, `zod`), [tsconfig.json](../mcp-servers/file-knowledge/tsconfig.json),
  [pnpm-workspace.yaml](../mcp-servers/file-knowledge/pnpm-workspace.yaml) with the `esbuild:
  allowBuilds` entry (the pnpm-11 hard-error fix), a slim
  [Dockerfile](../mcp-servers/file-knowledge/Dockerfile) on `node:24-bookworm-slim` (no browser needed,
  unlike web-search), plus `.dockerignore`, `.gitignore`, and `.env.example`. The source is a
  Streamable-HTTP entrypoint ([src/index.ts](../mcp-servers/file-knowledge/src/index.ts): session-keyed
  transports on `POST/GET/DELETE /mcp` + a `/healthz` probe), env-driven
  [config](../mcp-servers/file-knowledge/src/config.ts) (`PORT`, `DATABASE_URL`, `FILES_ROOT`,
  embedding/chunking knobs with safe defaults), a best-effort
  [db pool](../mcp-servers/file-knowledge/src/db.ts) to its own pgvector container, and a
  [server](../mcp-servers/file-knowledge/src/server.ts) that registers the **final-shape** `search`
  tool (query + optional `top_k`, returns `{ results: [...] }`) — a scaffold that returns an empty
  result set for now (ingestion lands in CP16/CP17, real retrieval in CP18), so the Host contract and
  the future `public.tools` row never change.
* **Compose + corpus:** three services were added to the single shared
  [supabase/docker-compose.yml](../supabase/docker-compose.yml) (no per-server compose file):
  `file-knowledge-db` (image `pgvector/pgvector:pg17`, its OWN `documents` corpus, migration
  auto-applied via `docker-entrypoint-initdb.d`), `mcp-file-knowledge` (built from the package, host
  port **loopback-only** `127.0.0.1:3020`, healthcheck via `node fetch /healthz`), and
  `file-knowledge-files` — a **web file-explorer** (`svenstaro/miniserve:0.29.0`, loopback-only
  `127.0.0.1:8081`) serving the *same* host directory the MCP server watches, so the Root Folder is
  browsable/uploadable in the browser as well as in Windows Explorer. The corpus lives on a host
  bind-mount [mcp-servers/file-knowledge/files/](../mcp-servers/file-knowledge/files/) (git-ignored,
  `.gitkeep` committed), mounted at `/data/files` (MCP server) and `/data` (miniserve). Added a
  dedicated `file-knowledge-db-data` volume and the `FILE_KNOWLEDGE_MCP_PORT_HOST` /
  `FILE_KNOWLEDGE_FILES_PORT_HOST` / `FILE_KNOWLEDGE_DB_PASSWORD` entries to
  [supabase/.env.example](../supabase/.env.example) (and the live git-ignored `.env`). The
  [documents migration](../mcp-servers/file-knowledge/migrations/0001_documents.sql) creates
  `CREATE EXTENSION vector`, the `documents` table (`content`, `metadata jsonb`, `embedding
  vector(3072)`) matching spec §6.2, and an HNSW cosine index.
* **Issues faced:** **pgvector cannot index a 3072-dim `vector`.** The spec DDL called for
  `CREATE INDEX ... USING hnsw (embedding vector_cosine_ops)`, but pgvector's hnsw/ivfflat indexes cap
  the `vector` type at **2000 dimensions** — `text-embedding-3-large` is 3072-dim, so that statement
  fails during initdb and would leave the DB container unhealthy. Diagnosed and fixed by indexing the
  **`halfvec(3072)` cast** instead (`halfvec` supports up to 4000 index dims): the column stays
  `vector(3072)` (Host contract / spec §6.2 unchanged) while the index — and CP18's retrieval
  `ORDER BY` — operate on `((embedding)::halfvec(3072)) halfvec_cosine_ops`. This is pgvector's own
  documented workaround for >2000-dim embeddings. Verified the index was created by initdb:
  `documents_embedding_hnsw_idx ... USING hnsw (((embedding)::halfvec(3072)) halfvec_cosine_ops)`.
* **Deviations:** (1) The **web file-explorer** uses `svenstaro/miniserve` rather than the
  `filebrowser` image floated during planning — miniserve needs no auth store or database, so it browses
  the folder (with upload + mkdir, and inline mp3/mp4 playback via direct links) out-of-the-box for
  loopback-only local admin use; the service is swappable for filebrowser/pgweb later. Hardening of this
  UI (or dropping it) is deferred to CP19. (2) The `documents` column type is `vector(3072)` as specced,
  but the **index/query path is `halfvec(3072)`** per the fix above — a retrieval-path detail CP18 must
  honour (query embeddings cast to `halfvec` in the `ORDER BY`). (3) No automated MCP-connection test
  was added yet (deferred to CP19 per the checkpoint map); CP15 was verified manually.
* **Verification:** `pnpm -C mcp-servers/file-knowledge install` (esbuild postinstall ran via
  allowBuilds) + `tsc --noEmit` clean; `docker compose config` renders all three services;
  `docker compose up -d --build` built the image (frozen-lockfile install OK) and started all three —
  `jarvis-file-knowledge-db` and `jarvis-mcp-file-knowledge` report **(healthy)**, `file-knowledge-files`
  **Up**; `GET :3020/healthz` → `{"status":"ok"}`; `GET :8081/` → `200` (Root Folder listing, sample
  `welcome.txt` visible); psql confirmed the `vector` extension, the `documents` table, and the halfvec
  HNSW index. The `search` tool returns a well-formed empty result set (retrieval pending CP18).

### Checkpoint 16: Text ingestion — watch → extract → chunk → embed → upsert

* **What was built:** the File-Knowledge server now actively ingests the Root Folder into its
  `documents` corpus. A [chokidar watcher](../mcp-servers/file-knowledge/src/watcher.ts) monitors
  `files/` for add/change/unlink and funnels each event through a single-slot task queue
  ([ingest.ts](../mcp-servers/file-knowledge/src/ingest.ts)) so ingestions never overlap. The pipeline
  (spec §5.2) is: [extract](../mcp-servers/file-knowledge/src/extract.ts) plain text — `.txt/.md/.csv/
  .json/.log/.tsv` read as UTF-8, `.docx` via `mammoth`, `.xlsx/.xls/.xlsm` via SheetJS
  (`XLSX.read(buffer)` → `sheet_to_csv` per sheet); any other extension (media/unknown) returns `null`
  and is skipped (media is catalogued in CP17, never embedded from bytes, per §5.3) →
  [chunk](../mcp-servers/file-knowledge/src/chunk.ts) with a token-based sliding window (512 tokens /
  50 overlap) using `js-tiktoken`'s `cl100k_base` (the `text-embedding-3-large` tokenizer) →
  [embed](../mcp-servers/file-knowledge/src/embeddings.ts) via OpenRouter's OpenAI-compatible
  `/embeddings` endpoint (batched, dimension-validated to 3072) →
  [upsert](../mcp-servers/file-knowledge/src/db.ts): `replaceDocumentChunks()` deletes the file's old
  rows and inserts the new ones in **one transaction** (a search never sees a half-updated document),
  keyed on `metadata->>'filename'` + `metadata->>'subfolder'` (the relative path). Each row's metadata
  is `{ filename, subfolder, mime, kind: 'text', sha, chunk, chunks }`. Deletes remove the file's rows;
  a `sha256` of the source bytes is stored so unchanged files are **skipped** on the boot re-scan
  (`ignoreInitial: false`), keeping restarts cheap and avoiding wasted embedding spend.
  [index.ts](../mcp-servers/file-knowledge/src/index.ts) starts the watcher after `listen` and closes
  it on shutdown. Deps added: `chokidar`, `mammoth`, `xlsx`, `js-tiktoken`
  ([package.json](../mcp-servers/file-knowledge/package.json)); new env knobs (`EMBEDDING_BATCH_SIZE`,
  `OPENROUTER_BASE_URL`, `WATCH_USE_POLLING`, `WATCH_POLL_INTERVAL`) added with safe defaults to
  [config.ts](../mcp-servers/file-knowledge/src/config.ts) and
  [.env.example](../mcp-servers/file-knowledge/.env.example). `OPENROUTER_API_KEY` was wired into the
  stack: added to [supabase/.env.example](../supabase/.env.example) (+ the live `.env`) and passed to
  the `mcp-file-knowledge` service in [docker-compose.yml](../supabase/docker-compose.yml). Without the
  key the server still serves `/mcp` + `/healthz` but ingestion logs a disabled warning and no-ops.
* **Issues faced:** (1) **Docker Desktop bind-mounts don't deliver inotify events for host-side
  changes.** With chokidar's default (inotify) watching, files added/edited from Windows Explorer were
  never detected inside the Linux container — only the boot scan saw them. Fixed by defaulting chokidar
  to **polling** (`usePolling`, 1s interval), env-overridable; this is the required mode for the
  primary use case (drop a file in Explorer → auto-ingest). (2) **SheetJS `XLSX.readFile` is undefined
  in an ESM/esbuild runtime** (it needs `fs` injected via `set_fs`, which the tsx/esbuild ESM path
  doesn't do) — threw `XLSX.readFile is not a function`. Fixed by reading the bytes ourselves
  (`node:fs/promises`) and parsing with `XLSX.read(buffer, { type: 'buffer' })`, which never needs
  `fs`. (3) `js-tiktoken@^1.0.22` doesn't exist (latest is `1.0.21`); pinned to `^1.0.21`.
* **Deviations:** Embeddings are generated by a **direct `fetch` to OpenRouter's `/embeddings`
  endpoint** rather than "via the Vercel AI SDK" as the spec (§5.2) phrases it. Rationale: the
  standalone ingestion server stays lean (its only heavy concern is document parsing), the round-trip
  is a single POST, and the OpenRouter routing + env-driven model/dimensions (the spec's actual
  sovereignty/"constant code" intent) are fully preserved. The `search` tool remains the CP15 stub —
  real pgvector retrieval is still CP18, untouched here.
* **Verification:** `tsc --noEmit` clean; image rebuilt (frozen-lockfile install OK) and all three
  services healthy. Live end-to-end against the running container: a multi-paragraph `.md` → **2
  chunks**; a file in a subfolder → `subfolder: "sub"` metadata; a `.xlsx` (SheetJS) → 1 chunk with the
  spreadsheet MIME; a fake `.png` → **correctly skipped** (no rows); psql confirmed each row carries the
  full metadata and a `vector_dims = 3072` embedding. Watcher lifecycle proven **live** (polling): a
  runtime edit re-embedded the file (sha changed), a delete removed its rows (`removed from corpus`), a
  brand-new file was ingested without restart, and an unchanged file was **skipped on restart** (no
  re-embed, hash match). Cleanup of all test files propagated deletes back to the single `welcome.txt`
  seed; `GET :3020/healthz` → `{"status":"ok"}`.

### Checkpoint 17: Media metadata-only cataloguing (image/audio/video pointers)

* **What was built:** the ingestion pipeline now catalogues recognised media as **metadata-only
  pointers** (spec §5.3) instead of skipping it. [extract.ts](../mcp-servers/file-knowledge/src/extract.ts)
  gained a `MediaKind = 'image' | 'audio' | 'video'` classifier (`mediaKind(filename)`) backed by an
  extension→family table (png/jpg/gif/webp/svg/heic/avif… , mp3/wav/flac/m4a/opus… , mp4/mov/mkv/webm/
  avi…), and its MIME table was extended to cover those types. In
  [ingest.ts](../mcp-servers/file-knowledge/src/ingest.ts), the `extractText === null` branch now calls
  `catalogueMedia()`: it `stat`s the file for its size, builds a short natural-language **descriptor**
  (e.g. *Audio file "briefing.mp3" (audio/mpeg, 4.9 KB) in the knowledge folder "…". This is a media
  file catalogued as a metadata-only pointer — its contents are not indexed. Open it in the file
  explorer to view or play it.*), embeds **only that descriptor** (never the media bytes), and upserts a
  **single** row via the existing transactional `replaceDocumentChunks`. Row metadata is `{ filename,
  subfolder, mime, kind: 'media', mediaType, size, sha }`. The change key is the SHA-256 of the
  **descriptor** (not the file bytes), so unchanged media is skipped on the boot re-scan without ever
  reading a potentially huge video. Non-media, non-text files (e.g. `.bin`, `.pdf`) remain skipped —
  the corpus only ever holds `kind: 'text'` or `kind: 'media'` rows, matching spec §5.3 / §4.4. No
  Host-contract or `search`-tool change (its description already advertised the media pointer shape);
  real retrieval is still CP18.
* **Issues faced:** None functional. Minor cosmetic note: `removePath` logs `removed from corpus` even
  for a deleted file that was never catalogued (e.g. the `.bin`), since the `DELETE` is an unconditional
  0-row no-op; left as-is (harmless).
* **Deviations:** "Media" is scoped to recognised **image/audio/video** extensions (the three families
  named in §5.3). Other unindexable types (PDF, archives, binaries) are **not** catalogued — the schema
  defines only `text` and `media` kinds, so inventing a third pointer kind would exceed the spec. Media
  files are fingerprinted by the descriptor hash (which depends on name/mime/size) rather than a
  content hash, to avoid reading large media bytes purely for change detection.
* **Verification:** `tsc --noEmit` clean; image rebuilt and healthy. Live against the running
  container: a `.png`, an `.mp3`, and an `.mp4` in a subfolder were each catalogued as one
  `kind: 'media'` row with the correct `mediaType`, MIME, `size`, subfolder, a natural-language
  descriptor, and a `vector_dims = 3072` embedding; a `.bin` was **correctly skipped** (no row). A
  container restart **skipped all three** unchanged media (no re-embed, descriptor-hash match). Deleting
  the media files propagated row deletes, returning the corpus to the single `welcome.txt` (`text`)
  seed; `GET :3020/healthz` → `{"status":"ok"}`.

### Checkpoint 18: Real pgvector RAG retrieval + registry registration

* **What was built:** the `search` tool now performs real semantic retrieval instead of returning the
  CP15 empty-set stub. [db.ts](../mcp-servers/file-knowledge/src/db.ts) gained a `searchDocuments(embedding,
  topK)` helper (plus a `SearchResult` type) that runs a pgvector nearest-neighbour query over
  `documents`, `ORDER BY (embedding)::halfvec(3072) <=> ($1)::halfvec(3072)` and returns `1 - distance`
  as a cosine-similarity `score`. **Both the stored column and the bound query parameter are cast to
  `halfvec(3072)`** — that is what lets the planner use the HNSW index, which is built on
  `((embedding)::halfvec(3072)) halfvec_cosine_ops` (pgvector caps `vector` indexes at 2000 dims, ours
  is 3072). It reuses the existing `pg.Pool` and throws on error so a failed search surfaces as an error
  rather than a silent empty result. [server.ts](../mcp-servers/file-knowledge/src/server.ts) now embeds
  the caller's query with the same `embedTexts` path used at ingest, calls `searchDocuments`, and returns
  `{ results: [{ content, metadata, score }] }` (default `top_k` = 5). With no `OPENROUTER_API_KEY` the
  corpus was never populated, so it returns a well-formed empty set; any retrieval error returns a
  structured `isError` payload. The stub's `countDocuments` touch was removed.
  * `supabase/migrations/0009_seed_file_knowledge.sql` (new) — idempotent seed modeled on 0004: (1)
    auto-registers the server in `public.tools` (`name='File Knowledge'`,
    `endpoint_url='http://mcp-file-knowledge:3020/mcp'`, `root_folder_path='file:///data/files'`, plus a
    data-manifest `description` telling the LLM to prefer local knowledge), guarded by
    `WHERE NOT EXISTS (… name='File Knowledge')`; then (2) calls
    `public.grant_default_tools_to_admins()`. Unlike Web Search (0007) it is **not** flagged
    `default_access`, so it is **admin-only by default** (least privilege) — future admins are covered by
    the `on_user_role_admin` trigger.
* **Issues faced:** None.
* **Deviations:** None. `supabase-types.ts` was **not** regenerated: 0009 is pure data (an `INSERT` plus a
  call to an existing function) with no DDL, so the generated schema types are byte-for-byte unchanged.
  No `jarvis-app` change was needed — the Host already discovers tools generically from the registry.
* **Verification:** `tsc --noEmit` clean; migration applied via
  `Get-Content … | docker exec -i jarvis-db psql -v ON_ERROR_STOP=1 …` → `INSERT 0 1` + grant ran;
  `public.tools` now lists **File Knowledge** (`is_active=t`, `default_access=f`) alongside Web Search.
  Image rebuilt and all services healthy. The retrieval SQL was proven directly (a self-embedding probe
  returned the source row at `score = 1.0000`), and **end-to-end live** through the MCP endpoint: a
  throwaway Streamable-HTTP client (`@modelcontextprotocol/sdk`) discovered the single `search` tool and
  a `search("welcome getting started", top_k: 3)` call returned the ingested `welcome.txt` chunk with its
  full `kind: 'text'` metadata and a real cosine `score` (~0.24). `GET :3020/healthz` → `{"status":"ok"}`.

### Checkpoint 19: Hardening, OWASP security review, connection test + docs

* **What was built:**
  * **Connection test** — [test/mcp-connection.test.mjs](../mcp-servers/file-knowledge/test/mcp-connection.test.mjs)
    (mirrors the web-search suite), wired as `pnpm test`. Five assertions against the live server: the
    MCP handshake exposes exactly the single `search` tool; `search` returns a well-formed
    `{ results: [{ content, metadata: { kind, … }, score }] }` payload (empty is valid when the corpus
    is empty / ingestion is keyless); `top_k` is bounded; an empty query is rejected by the schema
    (structured error, not a crash); and a dead endpoint raises a **catchable** connection error (the
    Host turns this into an injected "offline" status).
  * **Graceful shutdown / PID 1** — the [Dockerfile](../mcp-servers/file-knowledge/Dockerfile) `CMD` now
    runs **`node --import tsx src/index.ts`** directly instead of `pnpm start`. Neither the `pnpm`
    wrapper nor the `tsx` CLI (which itself spawns a child node) sits in the signal path, so node
    receives `SIGTERM` as its own signal and runs the existing `src/index.ts` handler (close watcher →
    transports → DB pool → `exit 0`). The compose service adds **`init: true`** (tini as PID 1) to
    forward the signal and reap children. Result: a Docker stop now completes in **~0.5 s** with a
    logged `received SIGTERM, shutting down…`, instead of the previous 10 s wait for `SIGKILL`.
  * **Container least-privilege** ([supabase/docker-compose.yml](../supabase/docker-compose.yml)):
    `mcp-file-knowledge` gains `cap_drop: [ALL]` + `security_opt: [no-new-privileges:true]` (the Node
    server needs no Linux capabilities); the `file-knowledge-files` web explorer (miniserve) gains
    `read_only: true` (it only ever writes into the mounted `/data` volume), `cap_drop: [ALL]` and
    `no-new-privileges:true`. Both remain **loopback-only**.
* **OWASP Top-10 review (file-knowledge server):**
  * **A01 Broken Access Control** — the server is bound to `127.0.0.1` only (never LAN/public) and
    authorization is enforced at the Host via `public.tools` RBAC; File Knowledge is **admin-only by
    default** (CP18, no `default_access`). Defense-in-depth: network isolation + Host grant check.
  * **A02 Cryptographic Failures** — no secrets are logged; `OPENROUTER_API_KEY` and the DB password
    arrive via env only; embeddings travel to OpenRouter over TLS.
  * **A03 Injection** — every SQL statement is parameterized (`$1/$2`); the pgvector literal is built
    **only** from validated numeric embeddings (length-checked to 3072, never a user string); the query
    is embedded and bound, never concatenated; no shell/OS command is ever executed.
  * **A04 Insecure Design** — corpus isolated in a dedicated pgvector DB; a single-slot ingestion queue
    prevents write races/embedding storms; media **bytes are never decoded or embedded** (metadata-only
    pointer).
  * **A05 Security Misconfiguration** — `cap_drop ALL`, `no-new-privileges`, read-only rootfs
    (miniserve), tini `init`, loopback binding, capped JSON body (`4mb`), bounded `top_k` (1–20), log
    rotation caps.
  * **A06 Vulnerable/Outdated Components** — pinned images (`pgvector/pgvector:pg17`,
    `svenstaro/miniserve:0.29.0`, `node:24-bookworm-slim`); `--frozen-lockfile` install with a
    supply-chain policy check.
  * **A07 Identification/Auth Failures** — auth/MFA are owned entirely by the Host; the MCP server has
    no user auth by design. miniserve is unauthenticated but loopback-only (accepted, see deviations).
  * **A08 Software/Data Integrity** — frozen lockfile + supply-chain verification at build; no dynamic
    `eval`/remote code.
  * **A09 Logging/Monitoring Failures** — structured server-side logs + `/healthz`; transport and
    `search` errors are logged server-side but return only **generic** messages (no stack traces leak to
    the caller).
  * **A10 SSRF** — the server makes exactly **one** outbound request, to the fixed OpenRouter base URL
    (no user-controlled URLs), so there is no SSRF surface (unlike web-search, which needs an explicit
    guard). Path traversal is likewise closed: `toFileRef` rejects anything escaping the Root Folder
    (`..`), and the watcher only emits paths under `FILES_ROOT`.
* **Issues faced:** None.
* **Deviations / accepted risks:**
  * **miniserve stays** (not replaced with an authenticated explorer): it needs no auth store and is
    unauthenticated, but the risk is mitigated by loopback-only binding + read-only rootfs + dropped
    capabilities, which is appropriate for single-admin local use. Swapping it for an auth'd explorer is
    left as a future option.
  * **Hardening scoped to the file-knowledge services** (this checkpoint's subject). The equivalent
    `init:`/`cap_drop`/`no-new-privileges` treatment could be applied to the web-search services in a
    later pass; left untouched to respect checkpoint boundaries.
* **Verification:** `node test/mcp-connection.test.mjs` → **ALL MCP-CONNECTION ASSERTIONS PASSED** (5
  checks) against the rebuilt, hardened container. `docker stop` measured at **0.55 s** with the SIGTERM
  handler logging its shutdown (graceful, no SIGKILL wait). The read-only miniserve still serves
  (`GET :8081 → HTTP 200`) and `GET :3020/healthz → {"status":"ok"}`; all three file-knowledge services
  came up healthy after the rebuild.

---

### Change: Web Search DB consolidated into the central Jarvis DB
* **What changed:** To honour the low memory/VRAM constraint, the dedicated `jarvis-web-search-db`
  Postgres container (and its `web-search-db-data` volume) was **dropped**. The web-search operational
  state (`fetch_cache` + `search_audit`) now lives in a new dedicated **`websearch` schema inside the
  central Jarvis DB** (`jarvis-db`), superseding the CP9 per-server DB described above.
  * **Migration:** relocated `mcp-servers/web-search/migrations/0001_state.sql` →
    `supabase/migrations/0010_web_search_state.sql`, rewritten to `CREATE SCHEMA websearch` +
    `websearch.fetch_cache` / `websearch.search_audit`; old file + folder removed.
  * **Compose:** removed the `web-search-db` service and `web-search-db-data` volume;
    `mcp-websearch` now `depends_on` the central `db` + `searxng`, and its `DATABASE_URL` points at
    `postgres://postgres:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB:-postgres}`.
  * **Env:** removed `WEB_SEARCH_DB_PASSWORD` from `supabase/.env(.example)`.
  * **Server code:** `src/db.ts` now qualifies queries with the `websearch.` schema; `src/config.ts`
    and `.env.example` comments updated. Docs (supabase/jarvis/jarvis-app descriptions,
    getting-started, implementation-steps) scrubbed of the "own Postgres container" claim.
* **Verified:** `docker compose config --quiet` OK; `tsc --noEmit` clean for the web-search server;
  migration `0010` applied to `jarvis-db`; stack recreated with `--remove-orphans` and the orphaned
  `jarvis-supabase_web-search-db-data` volume removed.

---

### Change: Nullability hardening on the identity/registry tables
* **What changed:** A data-validation pass over the authentication (`public.users`, `public.tools`,
  `public.user_tool_access`) and web-search (`websearch.fetch_cache`, `websearch.search_audit`)
  tables. Columns that always carry a value were tightened to **NOT NULL**; the headline fix is that
  `public.users.name` is now a **required** field (was nullable).
  * **Migration:** `supabase/migrations/0011_users_name_not_null.sql` — redefines
    `handle_new_user()` to populate `name` at insert (from `user_metadata.name`, falling back to
    email), backfills any NULLs, then sets `NOT NULL` on `users.name`, `users.role`,
    `users.mfa_enabled`, `users.created_at`, and `tools.is_active`.
  * **App:** `createUser` (admin actions) now passes `user_metadata: { name }` so the trigger sets
    the immutable name at insert; `supabase-types.ts` regenerated to drop the `| null` on those Rows.
  * **Findings:** `user_tool_access` (composite PK) and both `websearch` tables were already correct;
    `tools.description` and `search_audit.result_count` remain legitimately nullable (optional).
* **Verified:** `tsc --noEmit` + eslint clean (0 errors); migration applied to `jarvis-db`; an
  `information_schema.columns` audit confirms every required column is `is_nullable = NO`.

---

## Phase 3 — File-Knowledge redesign: "Folder-as-a-Corpus" + Universal Search

### Checkpoint 20: `corpora` schema, hash-partitioned `documents` & least-privilege `corpora_worker`

* **What was built:**
  * **[supabase/migrations/0012_corpora.sql](../supabase/migrations/0012_corpora.sql)** (idempotent) —
    the Phase-3 storage tier, folded into **jarvis-db** (no more dedicated pgvector container):
    * `CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;` — pgvector lives in the Supabase
      `extensions` schema, so the type/operators are `extensions.vector` / `extensions.halfvec`
      (verified pgvector **0.8.2** in `supabase/postgres:17.6.1.143`).
    * `CREATE SCHEMA corpora;` (owned by `postgres`, not the worker).
    * `corpora.documents` **HASH-partitioned on `corpus`** into **16** partitions (`documents_p00`–
      `documents_p15`, created via a `DO` loop). Columns: `id bigint GENERATED ALWAYS AS IDENTITY`,
      `corpus text NOT NULL`, `content text`, `metadata jsonb`, `embedding extensions.vector(3072)`,
      **`PRIMARY KEY (corpus, id)`** (partition key must be in the PK). HASH ⇒ new corpora hash into an
      existing partition, so **zero runtime DDL** is ever needed (preserves the CREATE-less worker).
    * Indexes on the **parent** (propagate to every partition): `documents_embedding_hnsw` =
      `hnsw ((embedding::extensions.halfvec(3072)) extensions.halfvec_cosine_ops)` (halfvec cast because
      pgvector caps `vector` indexes at 2000 dims — retrieval must cast the query to halfvec too in
      CP21), plus a btree `documents_corpus_idx (corpus)`.
    * **`corpora_worker`** login role, created once (idempotent `SELECT … WHERE NOT EXISTS … \gexec`),
      then `ALTER ROLE … WITH PASSWORD :'corpora_pw'` and `SET search_path = corpora, extensions`.
      Attributes: `LOGIN NOCREATEDB NOCREATEROLE NOBYPASSRLS` (NOSUPERUSER is the implicit default).
      Grants: `USAGE` on `corpora` + `extensions`, and `SELECT/INSERT/UPDATE/DELETE` on
      `corpora.documents` **only**. Revokes: `ALL ON SCHEMA public, auth`.
  * **Env:** added `CORPORA_WORKER_PASSWORD` to [supabase/.env](../supabase/.env) (generated 32-char
    base64url secret) and [supabase/.env.example](../supabase/.env.example) (placeholder). This is the
    single credential the file-knowledge MCP server will use in CP21.
* **Issues faced:**
  * **`postgres` is not a superuser** in the Supabase image (`rolsuper=f`, but `createrole`+`bypassrls`).
    An `ALTER/CREATE ROLE … NOSUPERUSER` fails with *"Only roles with the SUPERUSER attribute may alter
    roles with the SUPERUSER attribute."* Fix: omit `NOSUPERUSER` entirely (it is the default anyway);
    state only `NOCREATEDB NOCREATEROLE NOBYPASSRLS`, which `postgres` is allowed to set.
  * **psql `:'corpora_pw'` interpolation** does **not** happen with `-c` and must **not** be inside a
    `$$` block; it only interpolates when the script is fed over **stdin**. The migration therefore uses
    `\gexec` + `:'corpora_pw'` and the documented apply pipes the file to `psql` (a bulk apply without
    `-v corpora_pw` fails fast, which is the desired guard). The 16-partition `DO $$` loop needs no
    variable, so the dollar-quote there is safe.
  * A fresh role does **not** inherit `USAGE` on `extensions` (needed for the halfvec operator) — an
    explicit `GRANT USAGE ON SCHEMA extensions` is required (and `postgres` can grant it).
  * `SET ROLE corpora_worker` is refused for `postgres` in this image, so effective-privilege checks
    used the 3-arg `has_*_privilege(role, …)` form and a real password login instead.
* **Deviations / accepted risks:**
  * **`REVOKE … ON SCHEMA public FROM corpora_worker` is belt-and-suspenders, not the real control.**
    Supabase grants `USAGE` on `public` to `PUBLIC`, and a `PUBLIC` grant cannot be revoked from one
    role — so the worker still has `public` schema USAGE. The **actual** isolation from `public.tools` /
    `auth.users` is the **absence of any table privileges** (Supabase grants tables to
    anon/authenticated/service_role, never to this worker or to `PUBLIC`). Verified below. The `auth`
    revoke is a harmless no-op (`WARNING: no privileges could be revoked for "auth"`).
  * `NOBYPASSRLS` is defense-in-depth only: the worker uses a direct `pg` connection (no end-user JWT),
    so `auth.uid()` RLS never applies. Per-corpus isolation is enforced at the app layer (Host-injected
    `corpus = ANY($1)` in CP21/CP23), not by RLS — a compromised worker process can read all corpora
    (accepted, per the locked architecture).
* **Verification (all passed):**
  * Objects: `vector` extension present, `extensions.halfvec` type exists, `corpora.documents` exists;
    `relkind='p'` (partitioned), **16** child partitions, table empty.
  * Role attributes (`pg_roles`): `login`, `not_super`, `not_createdb`, `not_createrole`,
    `not_bypassrls` all **t**.
  * Effective grants (3-arg `has_*_privilege`): `INSERT`+`SELECT` on `corpora.documents` = **t**,
    `USAGE` on `corpora`+`extensions` = **t**, `SELECT` on `public.tools` = **f**, `SELECT` on
    `auth.users` = **f**.
  * **Live credential test** — connected over TCP as `corpora_worker` (its real password): `INSERT`,
    a self-cosine halfvec query (`WHERE corpus = ANY(ARRAY['__probe__'])` → score `1`), and `DELETE`
    all succeeded; `current_user=corpora_worker`, table left empty (`remaining=0`).
  * All DDL was first dry-run inside rolled-back transactions before writing the migration.
* **Not committed** (per workflow — the user commits manually). Suggested message:
  `feat(db): corpora schema, hash-partitioned documents, least-privilege corpora_worker`.

### Checkpoint 21: MCP server rewrite — corpus-tagged ingest + out-of-band universal search

* **What was built:**
  * **Storage moved to `jarvis-db`.** [config.ts](../mcp-servers/file-knowledge/src/config.ts) now
    documents `DATABASE_URL` as the central DB reached as `corpora_worker`
    (`postgres://corpora_worker:…@db:5432/postgres`); the role's `search_path` resolves `documents` →
    `corpora.documents` and the `vector`/`halfvec` types + operators from `extensions`. Added
    `internalApiToken` (`INTERNAL_API_TOKEN`).
  * **Corpus-tagged ingest.** [ingest.ts](../mcp-servers/file-knowledge/src/ingest.ts) `toFileRef` now
    derives **corpus = first path segment** and `subPath` = the remainder;
    **root-level files (no corpus) are skipped** with a log line. Row `metadata` carries
    `{ corpus, subPath, filename, … }`; media descriptors reference the corpus/subPath.
  * **Corpus-aware DB layer.** [db.ts](../mcp-servers/file-knowledge/src/db.ts):
    `searchDocuments(corpora, embedding, topK)` filters `WHERE corpus = ANY($2)` and short-circuits to
    `[]` when the corpora list is empty (fail-closed); `getDocumentSha` / `replaceDocumentChunks` /
    `deleteDocument` are keyed by `(corpus, subPath, filename)`; `INSERT` now writes the `corpus`
    column.
  * **Out-of-band search binding.** New
    [context.ts](../mcp-servers/file-knowledge/src/context.ts) holds an `AsyncLocalStorage` request
    context. [index.ts](../mcp-servers/file-knowledge/src/index.ts) decodes the
    **`x-jarvis-corpora`** header (base64 JSON string array; malformed ⇒ `[]`) and runs each
    `handleRequest` inside `runWithContext({ corpora })`; the
    [server.ts](../mcp-servers/file-knowledge/src/server.ts) `search` handler reads
    `currentCorpora()` and returns `{ results: [] }` when empty. The LLM never sees or controls the
    corpora set.
  * **Read-only discovery endpoint.** `GET /internal/corpora` returns `{ corpora: string[] }` (the
    immediate subdirectory names of `FILES_ROOT`), gated by a **constant-time** `x-internal-token`
    check (`timingSafeEqual`); empty/absent token ⇒ 401. No POST/PUT/DELETE surface.
  * **Compose/infra teardown.** [docker-compose.yml](../supabase/docker-compose.yml): the dedicated
    `file-knowledge-db` service + `file-knowledge-db-data` volume and the `file-knowledge-files`
    (miniserve) explorer were **removed**; `mcp-file-knowledge` now `depends_on: db (healthy)`, points
    `DATABASE_URL` at `db` as `corpora_worker`, and gains `INTERNAL_API_TOKEN`. The obsolete
    `mcp-servers/file-knowledge/migrations/0001_documents.sql` was deleted (schema now owned by CP20).
    Env: dropped `FILE_KNOWLEDGE_DB_PASSWORD` + `FILE_KNOWLEDGE_FILES_PORT_HOST`, added
    `INTERNAL_API_TOKEN` (real secret in `.env`, placeholder in `.env.example`).
* **Issues faced:**
  * `let transport` is not flow-narrowed inside the `runWithContext` closure, so the call uses
    `transport!.handleRequest(...)` after the earlier `if (!transport) return` guard.
  * Embeddings still go **direct to OpenRouter** for now (the Host embed-proxy + egress lockdown are
    CP24) — `OPENROUTER_API_KEY` remains on the container this checkpoint.
* **Deviations / accepted risks:**
  * The web file-explorer (miniserve) is gone: KB folders are now created out-of-band on the host FS
    (`mkdir files/<Name>`), per the locked architecture (terminal-only KB creation, no file APIs).
  * A missing/garbled `x-jarvis-corpora` header yields **zero** results rather than an error — the Host
    always injects it; failing closed is safer than surfacing a fault to the LLM.
* **Verification (all passed):**
  * `tsc --noEmit` clean; `docker compose config --quiet` OK; container rebuilt and came up
    **healthy**; `docker compose … --remove-orphans` removed the old `jarvis-file-knowledge-db` +
    `jarvis-file-knowledge-files` containers, and `jarvis-supabase_file-knowledge-db-data` was deleted.
  * **Ingest scoping:** creating `files/Sales/welcome.md` logged `1 chunk(s) embedded` and a root-level
    `files/loose.md` logged `skipped (root-level file, no corpus)`; `SELECT corpus, count(*) …` showed
    `Sales | 1` and no `loose.md`.
  * **Discovery endpoint:** `GET /internal/corpora` with the token → `{"corpora":["Sales"]}`; without
    the token → **401**.
  * **Out-of-band search (throwaway MCP client, since deleted):** `x-jarvis-corpora=[Sales]` → 1 hit,
    all `metadata.corpus === "Sales"`; `[Nope]` → 0 hits; **no header → 0 hits** (fail-closed).
  * **Cleanup:** test files + throwaway probe removed; the watcher's `unlink` handler cleared the rows,
    leaving `corpora.documents` empty (`remaining=0`).
* **Not committed** (per workflow — the user commits manually). Suggested message:
  `feat(file-knowledge): corpus-tagged ingest + out-of-band search on jarvis-db; drop dedicated DB + miniserve`.

### Checkpoint 22: Registry `corpus` column + folder->registry reconciliation

* **What was built:**
  * **Migration `supabase/migrations/0013_tools_corpus.sql`** (idempotent): `ALTER TABLE public.tools ADD
    COLUMN IF NOT EXISTS corpus text`; partial unique index `tools_corpus_key ON public.tools (corpus)
    WHERE corpus IS NOT NULL` (so the many `corpus IS NULL` rows are never constrained); and retired the
    CP18/`0009` singleton `name='File Knowledge'` row (`DELETE ... WHERE name='File Knowledge' AND corpus
    IS NULL` -> its `user_tool_access` grants cascade away). Regenerated `jarvis-app/supabase-types.ts`
    (UTF-8 no-BOM) so `tools.corpus: string | null` is in Row/Insert/Update.
  * **`jarvis-app/lib/mcp/reconcile.ts`** (NEW): `reconcileCorpora(admin)` fetches the file-knowledge
    server's read-only `GET {FILE_KNOWLEDGE_INTERNAL_URL}/internal/corpora` (header
    `x-internal-token: INTERNAL_API_TOKEN`, `cache:'no-store'`). `fetchCorpora()` returns `null` (not
    `[]`) on any unreachable/misconfigured/HTTP-error case so a transient outage never mass-deactivates
    rows. For each folder: insert a default-OFF row (`corpus=name`, shared endpoint
    `http://mcp-file-knowledge:3020/mcp`, `root_folder_path=file:///data/files/<name>`, `is_active=true`,
    `default_access=false`, generic LLM manifest description) or reactivate an existing inactive row;
    folders that disappeared flip `is_active=false` (row + grants kept). Best-effort, `import 'server-only'`,
    never throws (23505 concurrent-insert ignored).
  * **`app/(admin)/admin/tools/page.tsx`**: reconciles on RSC load (`await reconcileCorpora(admin)` before
    the registry query), now selects `corpus`, and renders a **"Sync corpora"** button wired to a new
    `syncCorpora()` server action (`actions.ts`, re-verifies `requireAdmin()`, reconciles, revalidates).
    `tools-registry.tsx` `RegistryTool` gained `corpus: string | null` and shows a "Corpus" badge.
  * **Env:** `jarvis-app/.env(.example)` add `FILE_KNOWLEDGE_INTERNAL_URL` (compose hostname in the
    example, `http://127.0.0.1:3020` loopback in `.env.local`) and `INTERNAL_API_TOKEN` (matches
    `supabase/.env`).
* **Issues faced:** First `supabase gen types` run captured stdout into a `$var` and passed the resulting
  `string[]` to `[IO.File]::WriteAllText`, which space-joins the array -> the whole file collapsed onto one
  line. Fixed by redirecting to the file first (preserves newlines, UTF-16) then reading `-Raw` and
  re-encoding UTF-8 no-BOM (237 lines).
* **Deviations:** Plan said "upsert one row per corpus"; used an explicit select-then-insert/update instead
  of `.upsert(onConflict:'corpus')` because a PostgREST upsert cannot use a **partial** unique index as its
  `ON CONFLICT` arbiter (needs the matching `WHERE` predicate). Same net effect, and the partial index still
  guards data integrity. Added a small "Corpus" badge (not in plan) for admin clarity.
* **Verification (programmatic, throwaway `scripts/cp22-check.mts`, since deleted — ran the REAL
  `reconcileCorpora` with a service-role client via `node --conditions=react-server --env-file=.env.local`):**
  * `tsc --noEmit` clean; `eslint` clean; migration applied (`ALTER TABLE` / `CREATE INDEX` / `DELETE 1` =
    the singleton removed).
  * Created `files/Sales` + `files/Engineering` -> `/internal/corpora` -> `{"corpora":["Engineering","Sales"]}`;
    reconcile inserted both rows `is_active=t, default_access=f`.
  * `user_tool_access` rows for corpus tools = **0** (default-off / opt-in, least privilege).
  * Removed `files/Engineering` -> reconcile -> Engineering `is_active=f`, Sales stays `t`; re-created it ->
    reconcile -> back to `t` (idempotent cycle, no duplicate rows).
  * Cleanup: throwaway script + both test folders deleted; `DELETE FROM public.tools WHERE corpus IS NOT
    NULL` (DELETE 2); `files/` back to just `.gitkeep`.
* **Not committed** (per workflow — the user commits manually). Suggested message:
  `feat(host): tools.corpus column + read-only folder->registry reconciliation (default-off)`.

### Checkpoint 23: Host search orchestration (connect-once, corpora-header injection)

* **What was built:**
  * **`jarvis-app/lib/mcp/registry.ts`**: `McpServer` gained `corpus: string | null`; `loadActiveServers`
    now selects `corpus` and maps it. Many corpus rows share one `endpointUrl`; non-corpus servers
    (web search) keep `corpus = null`.
  * **`jarvis-app/lib/mcp/tools.ts`**: `gatherAuthorizedTools` now **groups granted servers by
    `endpointUrl`** and connects each physical endpoint exactly once. For an endpoint whose granted rows
    carry a `corpus`, the caller's (deduped) corpora are bound out-of-band via the request header
    `x-jarvis-corpora = base64(JSON(corpora))` (new `encodeCorporaHeader`, byte-compatible with the
    server's `decodeCorporaHeader`), so the LLM sees a single `search` tool and can never widen the folder
    set. **Zero granted corpora ⇒ that endpoint is not connected at all** (no `search` tool).
    `connectServerTools(server, headers?)` threads the optional headers into `connectServer`.
  * **`jarvis-app/lib/mcp/client.ts`**: already accepted optional per-request `headers` on `connectServer`
    (added earlier) — no change needed. `authorize.ts` unchanged (corpus rows are ordinary grants).
* **Issues faced:** Running the throwaway verifier in plain `node` failed — `tools.ts` uses extensionless
  relative imports (`./authorize`) and the `@/` alias, which node's native TS type-stripping can't resolve.
  Solved by running through tsx's JS CLI entry
  (`mcp-servers/file-knowledge/node_modules/tsx/dist/cli.mjs`, tsx honours `tsconfig` paths + extensions)
  with `NODE_OPTIONS=--conditions=react-server` so `server-only` resolves to its empty react-server export.
  Also, the MCP `search` result is `{ content: [{ type:'text', text: '<json>' }] }`, so results must be
  read from `content[0].text` (JSON-parsed), not a top-level `.results`.
* **Deviations:** None (`client.ts` header support pre-existed).
* **Verification (programmatic, throwaway `scripts/cp23-check.mts`, since deleted — ran the REAL
  `gatherAuthorizedTools` via the tsx CLI + react-server condition against the live file-knowledge
  container; ingested `files/Sales/pricing.md` + `files/Engineering/architecture.md`, one chunk each):**
  * `tsc --noEmit` clean; `eslint` clean; `mcp-infra.test.mjs` ALL PASSED.
  * **Grant Sales only** → tool surface `{search_web, fetch_page_content, search}`; `search(...)` → **1 hit,
    all `metadata.corpus === "Sales"`**.
  * **Grant NONE (no corpus)** → surface `{search_web, fetch_page_content}` with **no `search` tool** (the
    file-knowledge endpoint was not connected).
  * **Grant Sales + Engineering** → `search` present; **2 hits spanning both corpora** (union), proving the
    single tool is scoped purely by the header derived from `user_tool_access`.
  * The admin's original corpus grants (0) were snapshotted and restored. Cleanup: throwaway script + both
    test folders removed (watcher cleared the rows); `DELETE FROM public.tools WHERE corpus IS NOT NULL`;
    `corpora.documents` = 0, corpus rows = 0, `files/` back to `.gitkeep`.
* **Not committed** (per workflow — the user commits manually). Suggested message:
  `feat(host): single search tool with out-of-band corpora binding from user_tool_access`.

### Checkpoint 24: Egress lockdown — Host embed proxy + no-key MCP container

* **What was built:**
  * **`jarvis-app/app/api/internal/embed/route.ts`** (NEW): `POST { texts: string[] } -> { embeddings:
    number[][] }`. `runtime='nodejs'`, `dynamic='force-dynamic'`, all responses `Cache-Control: no-store`.
    Gated by a constant-time (`timingSafeEqual`) check of `x-internal-token` against `INTERNAL_API_TOKEN`
    (wrong/absent -> 401). Validates the body (array of 1..256 non-empty strings, each <=200k chars),
    calls the fixed OpenRouter `/embeddings` URL (no user input in the URL -> no SSRF) with the Host's
    `OPENROUTER_API_KEY`, model/dimensions from `embeddingConfig()`, sorts by `index`, and validates every
    vector is exactly 3072 dims before returning. Provider/transport errors -> generic 502/503 (no leakage).
  * **`jarvis-app/proxy.ts`**: early bypass `if (pathname.startsWith('/api/internal/')) return NextResponse
    .next()` — machine-to-machine internal endpoints authenticate with `INTERNAL_API_TOKEN` and carry no
    user session, so they must skip the session guard (otherwise the token call is redirected to `/login`).
  * **Server `src/embeddings.ts`**: rewritten to POST chunks to `{HOST_EMBED_URL}/api/internal/embed` with
    the `x-internal-token` header (was a direct OpenRouter call). Still batches by `EMBEDDING_BATCH_SIZE`,
    one vector per input, dimension-validated. **The container no longer holds any provider key.**
  * **Server `src/config.ts`**: dropped `openrouterApiKey`, `openrouterBaseUrl`, `embeddingModelId`; added
    `hostEmbedUrl` (`HOST_EMBED_URL`). `src/ingest.ts` + `src/server.ts` gate ingestion/retrieval on
    `hostEmbedUrl && internalApiToken` (was `openrouterApiKey`).
  * **`supabase/docker-compose.yml`**: `mcp-file-knowledge` env now `HOST_EMBED_URL` (default
    `http://host.docker.internal:3000`) + `extra_hosts: host.docker.internal:host-gateway`; removed
    `OPENROUTER_API_KEY` and `EMBEDDING_MODEL_ID`. Added an `internal: true` `fk-internal` network
    **as the documented production egress-lockdown posture** (see Deviations). Env docs updated
    (`supabase/.env.example` + `mcp-servers/file-knowledge/.env.example`).
* **Issues faced:**
  * The MCP `search`/reconcile calls from a **host-based dev Host** need the container's published loopback
    port, and the container needs to reach the Host at `host.docker.internal` — but on **Docker Desktop an
    `internal: true` network severs BOTH** (published ports drop to `3020/tcp`, `host.docker.internal` ->
    `ENETUNREACH`). Verified: under `internal: true`, `fetch('https://openrouter.ai')` -> **BLOCKED
    (EAI_AGAIN)** (egress truly cut) but the dev Host<->MCP path is also cut.
  * Tried a bridge with `com.docker.network.bridge.enable_ip_masquerade: "false"` to keep connectivity while
    dropping NAT: on Docker Desktop this did **not** block egress (`openrouter.ai` REACHABLE) and also broke
    intra-network `db` routing. Abandoned.
  * The Host `proxy.ts` route guard initially redirected the token call to `/login` (200 HTML) — fixed with
    the `/api/internal/` bypass above.
* **Deviations:** On Docker Desktop, network-level zero-egress (`internal: true`) is **mutually exclusive**
  with the host-based dev Host (it needs the published port + `host.docker.internal`). So the **committed
  dev topology keeps the container on the default network**, and the enforced, always-on control is the
  **application layer**: the container holds **no OpenRouter key and has no code path to any external
  provider** — every embedding flows through the token-gated Host proxy, so corpus text cannot be
  exfiltrated to OpenRouter from the container regardless of network reachability. The `fk-internal`
  `internal: true` network is committed + documented as the **production** posture (containerize the Host on
  it, reach services by name, drop the published `ports:`) where zero network egress AND connectivity both
  hold. This corrects the plan's assumption that `host.docker.internal` is reachable from an internal
  network in dev.
* **Verification (live, throwaway `test/cp24-search-check.mjs`, since deleted):**
  * `tsc --noEmit` (server + Host) clean; `eslint` (app/lib/proxy.ts) clean; `docker compose config` OK.
  * `docker exec jarvis-mcp-file-knowledge printenv | Select-String OPENROUTER` -> **none**.
  * Embed route: **wrong token -> 401**; **correct token -> 200**, `{ embeddings }` = 2 vectors x 3072 dims.
  * Dropped `files/CP24Test/quantum.md` -> logs `[ingest] CP24Test/quantum.md: 1 chunk(s) embedded`
    (embedded via the Host, container has no key); `corpora.documents` row present with a non-null 3072-dim
    embedding. Corpora-scoped `search('zorptonium core calibration')` (header `x-jarvis-corpora =
    base64(["CP24Test"])`) -> **1 hit, score 0.5745, `metadata.corpus === "CP24Test"`** (query embedding
    also routed through the Host).
  * Under `internal: true` (temporary): `fetch('https://openrouter.ai')` -> **BLOCKED (EAI_AGAIN)**.
  * Cleanup: throwaway script + `files/CP24Test/` removed; `DELETE FROM corpora.documents WHERE
    corpus='CP24Test'`; `corpora.documents` = 0 rows; `files/` back to `.gitkeep` only.
* **Not committed** (per workflow — the user commits manually). Suggested message:
  `feat(file-knowledge): route embeddings through host proxy; lock MCP container egress`.

### Checkpoint 25: Hardening, security review, connection test & docs — Phase 3 COMPLETE

* **What was built:**
  * **`mcp-servers/file-knowledge/test/mcp-connection.test.mjs`** rewritten for the folder-as-corpus
    contract: (1) handshake exposes **exactly one** `search` tool; (2) result shape carries
    `content/metadata.corpus/metadata.kind/score`; (3) `top_k` bound; (4) empty query rejected;
    (5) **missing `x-jarvis-corpora` header -> empty** (fail-closed); (6) **unknown corpus -> empty**;
    (7) `GET /internal/corpora` -> **401 without the token**, **200 `{ corpora }` with it** (token from
    `INTERNAL_API_TOKEN`); (8) **no write endpoints** — `POST/PUT/DELETE/PATCH /internal/corpora` -> 404;
    (9) positive scoping — when a corpus has ingested rows, every hit is within the granted set (skipped
    when empty); (10) offline endpoint raises a catchable error. Helpers `encodeCorpora` (base64 JSON, Host-
    identical) + `connect(corpora)` bind the header via `requestInit.headers`. Still wired to `pnpm test`.
  * **Docs rewritten for Phase 3:**
    * `docs/creating-file-knowledge-mcp-server.md` — fully replaced the old "deploy a second independent
      server (own pgvector + miniserve + direct OpenRouter)" guide with the **folder-as-corpus** workflow:
      `mkdir files/<Name>` -> auto-ingest -> **Sync corpora** (reconcile, default-OFF) -> grant -> chat,
      plus a security section (one tool + out-of-band scoping, terminal-only creation, `corpora_worker`,
      zero container egress) and end-to-end verification.
    * `docs/jarvis-description.md` — §3 (central `corpora.documents`, no per-server pgvector; Windows
      Explorer only, no web uploader, terminal-only KB creation), §4.2 (`tools.corpus` column), §4.4
      (rewrote `documents` -> partitioned `corpora.documents` + halfvec HNSW), §5.1/§5.2 ("One Folder = One
      Corpus"; embeddings via the Host proxy, no key in the container), §5.3 (per-corpus authorization).
    * `docs/jarvis-app-description.md` — file tree, embeddings row (Host embed proxy), §5.6 (single tool +
      out-of-band `x-jarvis-corpora`), §6.2 (central `corpora.documents`, no per-server DB container),
      sovereignty note (Host brokers embeddings; container has no key/egress).
    * `getting-started.md` — reviewed; it contains no file-knowledge/corpus specifics, so no change needed.
  * Repo memory updated (`file-knowledge-server.md` CP24/CP25 sections).
* **OWASP Top-10 review (Phase 3 file-knowledge):**
  * **A01 Broken Access Control:** corpus selection is **out-of-band** — the LLM only sees one `search`
    tool and can neither name nor widen corpora; the Host derives the granted set from `user_tool_access`
    and injects `x-jarvis-corpora`. Fail-closed everywhere (missing/empty header, unknown/ungranted corpus
    -> empty). New KBs are **default-OFF/opt-in**. Verified live (test items 5–9 + CP23).
  * **A01/A04 Least privilege:** the server reaches storage only as `corpora_worker`. Re-verified live:
    `SELECT public.users` -> **permission denied for table users**; `CREATE TABLE corpora.evil` ->
    **permission denied for schema corpora**; DML on `corpora.documents` works (ingest + search). No DDL,
    no cross-schema reach.
  * **A03 Injection:** all SQL is parameterized; the vector literal is built solely from length-validated
    numeric embeddings (never user strings); `corpus = ANY($1)` bound from the decoded header.
  * **A10 SSRF / egress:** the MCP container holds **no** OpenRouter key and no code path to any external
    host — every embedding flows through the Host's token-gated proxy at a **fixed** OpenRouter URL (no
    user input in the URL). `POST /api/internal/embed` and `GET /internal/corpora` require
    `INTERNAL_API_TOKEN` (constant-time compare). Production adds network-level zero egress via the
    documented `fk-internal` (`internal: true`).
  * **A05 Misconfiguration / A09:** no write/upload/mkdir surface (terminal-only KB creation); generic
    error messages (no stack leaks); `no-store` on internal routes; loopback-only published ports in dev.
    `proxy.ts` bypass is scoped to `/api/internal/*`, whose handlers enforce their own token.
* **Issues faced:** `corpora_worker` privilege probe first hit **peer auth** over the unix socket — must
  connect over TCP (`-h 127.0.0.1`) to use password auth. None otherwise.
* **Deviations:** The connection test's positive-hit assertion is **conditional** on ingested data (skipped
  cleanly when no corpus has rows) so `pnpm test` stays deterministic without seeding; the fail-closed and
  no-write assertions are unconditional. `getting-started.md` needed no edits (no corpus content).
* **Verification:** `tsc --noEmit` (server + Host) clean; `eslint` (app/lib/proxy.ts) clean;
  `mcp-connection.test.mjs` **ALL PASSED** (with `INTERNAL_API_TOKEN` set: single tool, fail-closed scoping,
  token gate, no-write, offline); host `mcp-infra.test.mjs` ALL PASSED. Test corpora cleaned up
  (`corpora.documents` = 0 rows; `files/` back to `.gitkeep`).
* **Not committed** (per workflow — the user commits manually). Suggested message:
  `chore(file-knowledge): phase-3 hardening, security review, connection test, and docs`.

### Change: Ingest PDF, all Excel formats & presentations

* **What was built:**
  * **`mcp-servers/file-knowledge/src/extract.ts`** — extended the **extract** stage (spec §5.2) with three
    document parsers; chunk → embed → upsert are untouched (they operate on plain text regardless of source
    format), so the new formats flow through the existing pipeline unchanged.
    * **PDF (`.pdf`)** via `unpdf` (`extractText(bytes, { mergePages: true })`) — pure-JS, bundles pdf.js,
      needs no canvas for text extraction. Scanned/image-only PDFs yield no embedded text → empty string,
      which the caller already handles as "empty" (stale chunks cleared).
    * **Excel — all formats:** the SheetJS branch grew from `.xlsx/.xls/.xlsm` to also cover
      **`.xlsb/.ods/.fods`** (still `XLSX.read(buffer)` → CSV-per-sheet).
    * **Presentations (`.pptx`, `.odp`)** via `officeparser` (`parseOfficeAsync(buffer)`).
    * New **`guard()`** wrapper around every binary parser: a corrupt/password-protected/unsupported file
      logs `[extract] … failed to parse …` and returns `null` (routed to media cataloguing = a no-op for
      documents) instead of throwing and stalling the single-slot ingest queue.
    * `MIME_BY_EXTENSION` extended for all new extensions (`application/pdf`, presentationml, ODF
      spreadsheet/presentation, xlsb binary).
  * **Deps:** added `unpdf` + `officeparser` (both pure JS — no native build step; `unpdf` pulls an optional
    `@napi-rs/canvas` platform pkg + `pdfjs-dist`, unused on the text path). Lockfile refreshed; `--frozen-lockfile`
    verified for the Docker build.
  * **`mcp-servers/file-knowledge/test/extract.test.mjs`** (new) + `test:extract` script
    (`node --import tsx`): self-contained fixtures generated in-memory — a hand-built minimal PDF (computed
    xref), SheetJS `.xlsb`/`.ods` writers, and a hand-built minimal `.pptx` zip (stored-entry ZIP builder via
    `zlib.crc32`). Asserts text extraction for each, graceful corrupt-file skip, and `mimeFor` mappings.
* **Deviations:** Legacy **binary `.ppt`** is **not** supported (no maintained pure-JS parser) — skipped. No
  **OCR**: scanned/image-only PDFs produce no text (out of scope; would need native Tesseract).
* **Verification:** `pnpm test:extract` **ALL PASSED** (pdf/xlsb/ods/pptx extracted, corrupt `.pdf` skipped,
  MIME map); `tsc --noEmit` clean; `pnpm install --frozen-lockfile` up to date. Picked up in the running stack
  via `docker compose -f supabase/docker-compose.yml up -d --build mcp-file-knowledge`.
* **Not committed** (per workflow — the user commits manually).