# Implementation Steps — Project Jarvis (Phase 1 + Web Search)

> **Execution Rule (READ FIRST).** We build **one checkpoint at a time**. The agent writes only the
> code for the current checkpoint, then **stops**. You run the verification, commit, and give an
> explicit **green light** before the next checkpoint begins. No checkpoint may be skipped or merged.
>
> **NEVER commit to Git automatically.** The agent must **not** run `git commit`, `git add … && commit`,
> `git push`, or any other command that creates or publishes a commit. Committing is a **manual step the
> user performs**. The agent may *prepare* the exact commit message (see each checkpoint's **Commit**
> line) and may show `git status`/`git diff`, but the human always runs the commit itself.
>
> **Read the docs before every checkpoint.** Before starting any checkpoint task, the agent must review
> **all** of the project docs — especially [implementation-steps.md](implementation-steps.md) (the plan)
> and [implementation-log.md](implementation-log.md) (the running audit trail) — plus the source specs
> below, so the work stays consistent with what came before.
>
> **Source docs:** [jarvis-description.md](jarvis-description.md) (spec),
> [jarvis-app-description.md](jarvis-app-description.md) (Host plan),
> [supabase-description.md](supabase-description.md) (DB tier).

---

## How to use this file

Each checkpoint has:

- **Goal** — what exists when the checkpoint is done.
- **Do** — the concrete build actions (files created/edited).
- **Verify** — manual steps **and/or** an executable test to prove it works.
- **Commit** — the exact Git checkpoint commit message.

Two checkpoints ship **executable test scripts** for the critical backend paths:
- **CP5** — Supabase authentication + MFA flow (`tests/auth-flow.test.mjs`).
- **CP9** — MCP server connection + tools + offline handling (`mcp-servers/web-search/test/mcp-connection.test.mjs`).

> **Green-light phrase:** reply `proceed to CP<n>` once tests pass and the checkpoint is committed.

---

## Prerequisites (one-time)

| Requirement | Notes |
|---|---|
| **Docker Desktop** (WSL2 backend) | Allocate **8 GB** RAM in `%UserProfile%\.wslconfig`. |
| **Node LTS** + **pnpm** | `corepack enable && corepack prepare pnpm@latest --activate`. |
| **Git** | Repo is already version-controlled. |
| **OpenRouter API key** | Chat **and** embeddings both route through OpenRouter. |
| **psql** (optional) | Handy for DB verification; otherwise use Studio. |

---

## Checkpoint map

| CP | Title | Test artifact |
|---|---|---|
| CP0 | Repo baseline, `.gitignore`, docs | manual |
| CP1 | Central Supabase stack up | manual (health + Studio) |
| CP2 | Central schema + RLS + triggers | SQL assertions |
| CP3 | Next.js app scaffold | manual (renders) |
| CP4 | Supabase SSR clients + middleware | manual (redirect) |
| CP5 | **Auth + mandatory MFA flow** | **`tests/auth-flow.test.mjs`** |
| CP6 | Chat + LLM streaming (OpenRouter) | manual (stream) |
| CP7 | MCP client infra (registry/authorize/resilience) | unit |
| CP8 | SearXNG service | manual (`format=json`) |
| CP9 | **Web Search MCP server (own DB + tools)** | **`mcp-connection.test.mjs`** |
| CP10 | Register + grant web-search; wire into `/api/chat` | manual (RBAC + offline) |
| CP11 | Admin dashboard | manual (toggle) |
| CP12 | Hardening + security review + README | checklist |
| CP13 | Admin dashboard, auth & user management (live MCP health) | manual |
| CP14 | Zero-Email pivot — out-of-band provisioning (temp passwords) | manual + E2E |

*(CP13–CP14 were added after the original Phase-1 plan; full detail lives in
[implementation-log.md](implementation-log.md). Several smaller follow-ups — default tool access,
display names, password strength, sign-out chat clear — are also logged there.)*

### Phase 2 — Local File-Knowledge MCP server (RAG over a watched `files/` folder)

> Mirrors the web-search layout: source in `mcp-servers/file-knowledge/`; services added to the
> **single** `supabase/docker-compose.yml` (no separate compose). Corpus = a host **bind-mount**
> `files/` browsable in **Windows Explorer** + a bundled **web file-explorer**. Its `documents`
> vectors live in a **dedicated pgvector container** in the shared stack. **No Approach P** —
> everything under `files/` is authorized corporate knowledge (tool-level RBAC only).

| CP | Title | Test artifact |
|---|---|---|
| CP15 | Scaffold `file-knowledge` server + its pgvector DB + web file-explorer (compose wiring) | manual (boot + `/healthz` + Explorer/web UI) |
| CP16 | Text ingestion: chokidar watcher → extract (md/txt/docx/xlsx) → chunk → embed → upsert/delete | ingest test |
| CP17 | Media metadata-only cataloguing (image/audio/video → searchable descriptor pointer) | manual |
| CP18 | `search` RAG tool + register in `public.tools` + admin grant | connection test + RBAC |
| CP19 | Hardening + security review + docs/log | checklist |

*(Detailed CP15–CP19 sections are written one checkpoint at a time as we build, per the workflow.)*

---

## CP0 — Repository baseline

**Goal:** clean, ignore-safe repo with all planning docs committed.

**Do:**
- Confirm root `.gitignore` and folder `.gitignore`s exist (`jarvis-app/`, `supabase/`, `mcp-servers/`).
- Ensure all five docs are present: `jarvis-description.md`, `jarvis-app-description.md`,
  `supabase-description.md`, `implementation-steps.md`, `temp-claude-questions-and-answers.md`.

**Verify:**
```powershell
git status                      # only intended files staged
git check-ignore -v supabase/.env  # prints a rule → secrets are ignored (expected)
```

**Commit:** `chore: repo baseline, gitignore, and planning docs`

---

## CP1 — Central Supabase stack

**Goal:** the full self-hosted Supabase bundle runs locally.

**Do:**
- Add `supabase/docker-compose.yml` (Postgres 17 + pgvector, GoTrue, Storage, Studio, Kong, Realtime,
  meta, pooler) and `supabase/.env` (from `.env.example`) with generated `JWT_SECRET`, `ANON_KEY`,
  `SERVICE_ROLE_KEY`, `POSTGRES_PASSWORD`, and GoTrue MFA + `JWT_EXPIRY=3600` settings
  ([supabase-description.md](supabase-description.md) §10).

**Verify:**
```powershell
cd supabase
docker compose up -d
docker compose ps                       # all services "healthy"/"running"
curl.exe http://localhost:54321/auth/v1/health   # {"date":...,"description":"GoTrue..."}
Start-Process http://localhost:54323    # Studio loads in browser
```

**Commit:** `feat(supabase): self-hosted stack with GoTrue MFA + short JWT expiry`

---

## CP2 — Central schema, RLS & triggers

**Goal:** `users`, `tools`, `user_tool_access` exist; RLS enforces `aal2`; identity-sync + grant
triggers exist.

**Do:**
- `supabase/migrations/0001_schema.sql` — tables (master spec §4.1–4.3; **no** `documents`).
- `supabase/migrations/0002_rls.sql` — `ENABLE ROW LEVEL SECURITY` + `restrictive` `aal2` policies +
  self-access + admin-via-service-role ([supabase-description.md](supabase-description.md) §8).
- `supabase/migrations/0003_triggers.sql` — `auth.users → public.users` sync; idempotent
  "grant default tools to all admins" function.

**Verify (SQL assertions):** run against the DB (Studio SQL editor or psql). Expect all `t`:
```sql
-- Tables exist and documents does NOT exist centrally.
SELECT to_regclass('public.users')            IS NOT NULL AS users_ok,
       to_regclass('public.tools')            IS NOT NULL AS tools_ok,
       to_regclass('public.user_tool_access') IS NOT NULL AS uta_ok,
       to_regclass('public.documents')        IS NULL     AS no_central_documents;

-- RLS enabled on every app table.
SELECT bool_and(relrowsecurity) AS rls_all_on
FROM pg_class
WHERE relname IN ('users','tools','user_tool_access');

-- At least one restrictive aal2 policy present.
SELECT count(*) > 0 AS aal2_policy_present
FROM pg_policies
WHERE schemaname='public' AND qual ILIKE '%aal2%';
```

**Commit:** `feat(db): central schema, restrictive aal2 RLS, identity + grant triggers`

---

## CP3 — Next.js app scaffold

**Goal:** `jarvis-app/` runs with Tailwind + shadcn/ui and pinned Node.

**Do:**
```powershell
cd jarvis-app
pnpm create next-app@latest . --ts --app --tailwind --eslint --src-dir=false --import-alias "@/*"
pnpm add ai @ai-sdk/mcp @openrouter/ai-sdk-provider @supabase/supabase-js @supabase/ssr zod mammoth xlsx
pnpm add -D @types/node
# .nvmrc + package.json "engines" pin to Node LTS
npx shadcn@latest init
```

**Verify:**
```powershell
pnpm dev            # http://localhost:3000 renders the default page
node -v             # matches .nvmrc
```

**Commit:** `feat(app): next.js app router scaffold with tailwind + deps`

---

## CP4 — Supabase SSR clients + middleware

**Goal:** browser/server/admin clients + session-refresh middleware.

**Do:**
- `lib/supabase/{client,server,admin}.ts` and `middleware.ts` (SSR proxy using `getClaims()`).
- `jarvis-app/.env.local` from `.env.example` (`NEXT_PUBLIC_SUPABASE_URL`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).
- `pnpm dlx supabase gen types typescript` → `supabase-types.ts`.

**Verify:** visiting a protected path while signed-out redirects to `/login`; a Set-Cookie refresh
appears on navigation. Confirm the service-role key is **not** present in any client bundle
(`pnpm build` then grep `.next` for the key → **no match**).

**Commit:** `feat(app): supabase ssr clients + session middleware`

---

## CP5 — Authentication + mandatory MFA  ⭐ (executable test)

**Goal:** login → forced TOTP enrollment → `aal2` step-up; RLS blocks data at `aal1`.

**Do:**
- Build `/login`, `/mfa/enroll`, `/mfa`, the protected `(app)` layout guard, and `lib/auth/guards.ts`
  ([jarvis-app-description.md](jarvis-app-description.md) §7).
- Add the test deps: `pnpm add -D otplib dotenv`.
- Create the test script below.

**Test script — `tests/auth-flow.test.mjs`:**
```js
// Validates: signup -> TOTP enroll -> aal1 blocked by RLS -> aal2 verified -> RLS allows self-read.
// Run: node tests/auth-flow.test.mjs   (loads jarvis-app/.env.local)
import { createClient } from '@supabase/supabase-js';
import { authenticator } from 'otplib';
import { config } from 'dotenv';
import assert from 'node:assert/strict';

config({ path: 'jarvis-app/.env.local' });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
assert(url && anon && service, 'Missing Supabase env');

const email = `test_${Date.now()}@jarvis.local`;
const password = 'Test-Passw0rd!';

const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
const user = createClient(url, anon, { auth: { autoRefreshToken: false, persistSession: false } });

async function main() {
  // 1. Create a confirmed user via the admin API.
  const { data: created, error: cErr } = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
  });
  assert(!cErr, `createUser failed: ${cErr?.message}`);
  console.log('✓ user created', created.user.id);

  // 2. Sign in -> aal1 session.
  const { data: signIn, error: sErr } = await user.auth.signInWithPassword({ email, password });
  assert(!sErr, `signIn failed: ${sErr?.message}`);
  const aal1 = signIn.session;
  console.log('✓ signed in (aal1)');

  // 3. At aal1, a restrictive aal2 RLS policy must block reads of public.users.
  const { data: blocked } = await user.from('users').select('*');
  assert((blocked ?? []).length === 0, 'RLS should block user rows at aal1');
  console.log('✓ RLS blocks data at aal1');

  // 4. Enroll a TOTP factor.
  const { data: enroll, error: eErr } = await user.auth.mfa.enroll({ factorType: 'totp' });
  assert(!eErr, `enroll failed: ${eErr?.message}`);
  const factorId = enroll.id;
  const secret = enroll.totp.secret;
  console.log('✓ TOTP factor enrolled');

  // 5. Challenge + verify with a generated code -> aal2.
  const { data: challenge, error: chErr } = await user.auth.mfa.challenge({ factorId });
  assert(!chErr, `challenge failed: ${chErr?.message}`);
  const code = authenticator.generate(secret);
  const { data: verify, error: vErr } = await user.auth.mfa.verify({
    factorId, challengeId: challenge.id, code,
  });
  assert(!vErr, `verify failed: ${vErr?.message}`);
  console.log('✓ MFA verified (aal2)');

  // 6. Confirm assurance level is aal2.
  const { data: aal } = await user.auth.mfa.getAuthenticatorAssuranceLevel();
  assert(aal.currentLevel === 'aal2', `expected aal2, got ${aal.currentLevel}`);
  console.log('✓ currentLevel = aal2');

  // 7. At aal2, self-read now succeeds under RLS.
  const { data: rows, error: rErr } = await user.from('users').select('id,email,role');
  assert(!rErr, `self-read failed: ${rErr?.message}`);
  assert(rows.length === 1 && rows[0].email === email, 'self-read should return exactly the own row');
  console.log('✓ RLS allows self-read at aal2');

  // Cleanup.
  await admin.auth.admin.deleteUser(created.user.id);
  console.log('\nALL AUTH-FLOW ASSERTIONS PASSED');
}

main().catch((e) => { console.error('✗ AUTH-FLOW FAILED:', e.message); process.exit(1); });
```

**Verify:**
```powershell
node tests/auth-flow.test.mjs      # expect "ALL AUTH-FLOW ASSERTIONS PASSED"
```
Also click through the UI once: signed-out → `/login`; no-TOTP → `/mfa/enroll`; aal1 → `/mfa`;
aal2 → `/chat`.

**Commit:** `feat(auth): mandatory TOTP MFA with aal2 enforcement + passing auth-flow test`

---

## CP6 — Chat + LLM streaming (session-only history)

**Goal:** streaming chat via OpenRouter with `sessionStorage` history, "New Chat", and the
`CHAT_MODEL_CONTEXT_LENGTH` guardrail. No tools yet.

**Do:**
- `lib/ai/provider.ts` (resolve `CHAT_MODEL_ID`/`EMBEDDING_MODEL_ID` via `@openrouter/ai-sdk-provider`).
- `lib/ai/context.ts` (summarize old turns).
- `app/api/chat/route.ts` (`streamText`) + `useChat` UI backed by `sessionStorage` + "New Chat".

**Verify:** send "hello" → tokens stream back; refresh keeps history; "New Chat" clears it; closing
the tab wipes it. Temporarily set a bad `OPENROUTER_API_KEY` → a friendly error message (no stack
trace) confirms graceful handling (§12).

**Commit:** `feat(chat): openrouter streaming chat with session-only history + guardrail`

---

## CP7 — MCP client infrastructure

**Goal:** registry/authorize/resilience helpers exist and are unit-tested in isolation.

**Do:**
- `lib/mcp/registry.ts` (load active servers from `public.tools`).
- `lib/mcp/authorize.ts` (resolve authorized `tool_id`s; fail-closed).
- `lib/mcp/client.ts` (`createMCPClient` over Streamable HTTP; close on finish).
- `lib/mcp/resilience.ts` (timeout + try/catch → `{ status:'unavailable', tool, reason }`).

**Verify:** a small unit test proves `authorize` returns `[]` for a user with no grants (least
privilege) and that `resilience.wrap()` converts a thrown/timeout into a status object rather than
re-throwing.

**Commit:** `feat(mcp): registry, fail-closed authorize, and resilience wrapper`

---

## CP8 — SearXNG service

**Goal:** private SearXNG returns JSON.

**Do:**
- Add the `searxng` service to `supabase/docker-compose.yml` (internal network only).
- `supabase/searxng/settings.yml` with `search: { formats: [html, json] }` and a generated
  `server.secret_key`.

**Verify:**
```powershell
docker compose up -d searxng
curl.exe "http://localhost:8080/search?q=model+context+protocol&format=json" | Select-String '"results"'
```
Expect a JSON body containing a `results` array.

**Commit:** `feat(search): self-hosted searxng with json output`

---

## CP9 — Web Search MCP server  ⭐ (executable test)

**Goal:** an independent MCP server exposing `search_web` + `fetch_page_content`, backed by SearXNG +
Playwright, with its **own** Postgres container.

**Do:**
- `mcp-servers/web-search/` — TypeScript MCP server (Streamable HTTP on `:3010/mcp`):
  - `search_web({ query, max_results })` → calls `${SEARXNG_URL}/search?...&format=json`; returns
    `[{ title, url, snippet }]` (capped by `SEARCH_MAX_RESULTS`).
  - `fetch_page_content({ url })` → **SSRF check** (http/https only; block private/loopback/
    link-local/metadata ranges) → Playwright render → `@mozilla/readability` → `turndown` →
    `{ url, markdown }` (capped by `FETCH_MAX_CHARS`); optional `fetch_cache` read/write.
  - Zod schemas with precise descriptions so the LLM knows *search vs. read*.
  - Graceful internal handling: SearXNG down → structured error result (not a throw).
- `mcp-servers/web-search/migrations/0001_state.sql` (`fetch_cache`, `search_audit`).
- Add `web-search-db` (Postgres) + `mcp-websearch` services to the compose stack.
- Test deps: `pnpm add -D @modelcontextprotocol/sdk`.

**Test script — `mcp-servers/web-search/test/mcp-connection.test.mjs`:**
```js
// Validates: MCP handshake, tool list, search_web shape, fetch_page_content markdown, offline path.
// Run (server must be up): node mcp-servers/web-search/test/mcp-connection.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import assert from 'node:assert/strict';

const ENDPOINT = process.env.WEB_SEARCH_MCP_URL ?? 'http://localhost:3010/mcp';

async function connect() {
  const client = new Client({ name: 'jarvis-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(ENDPOINT)));
  return client;
}

async function main() {
  const client = await connect();

  // 1. Handshake + tool discovery.
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['fetch_page_content', 'search_web'], `unexpected tools: ${names}`);
  console.log('✓ handshake + two tools exposed');

  // 2. search_web returns compact snippets only (no page bodies).
  const s = await client.callTool({ name: 'search_web', arguments: { query: 'model context protocol', max_results: 3 } });
  const results = JSON.parse(s.content[0].text);
  assert(Array.isArray(results) && results.length > 0, 'search_web returned no results');
  for (const r of results) {
    assert(r.title && r.url && 'snippet' in r, 'result missing title/url/snippet');
    assert(!('markdown' in r), 'search_web must NOT return page bodies');
  }
  console.log(`✓ search_web returned ${results.length} snippet(s)`);

  // 3. fetch_page_content returns clean markdown for a chosen URL.
  const f = await client.callTool({ name: 'fetch_page_content', arguments: { url: results[0].url } });
  const page = JSON.parse(f.content[0].text);
  assert(page.url === results[0].url && typeof page.markdown === 'string' && page.markdown.length > 0,
    'fetch_page_content returned no markdown');
  assert(!/<[a-z][\s\S]*>/i.test(page.markdown), 'markdown should not contain raw HTML tags');
  console.log('✓ fetch_page_content returned clean markdown');

  // 4. SSRF guard: internal URLs must be refused (structured error, not a crash).
  const ssrf = await client.callTool({ name: 'fetch_page_content', arguments: { url: 'http://169.254.169.254/latest/meta-data/' } });
  const ssrfBody = JSON.parse(ssrf.content[0].text);
  assert(ssrfBody.status === 'error' || ssrfBody.error, 'SSRF target should be refused');
  console.log('✓ SSRF target refused');

  await client.close();

  // 5. Offline path: connecting to a dead endpoint must throw a catchable error
  //    (the HOST converts this into an injected "offline" status — see /api/chat).
  let offlineHandled = false;
  try {
    const dead = new Client({ name: 'jarvis-test', version: '1.0.0' });
    await dead.connect(new StreamableHTTPClientTransport(new URL('http://localhost:3999/mcp')));
  } catch {
    offlineHandled = true;
  }
  assert(offlineHandled, 'offline endpoint should raise a catchable connection error');
  console.log('✓ offline endpoint raises a catchable error (host injects status)');

  console.log('\nALL MCP-CONNECTION ASSERTIONS PASSED');
}

main().catch((e) => { console.error('✗ MCP-CONNECTION FAILED:', e.message); process.exit(1); });
```

**Verify:**
```powershell
docker compose up -d web-search-db mcp-websearch searxng
node mcp-servers/web-search/test/mcp-connection.test.mjs   # expect "ALL MCP-CONNECTION ASSERTIONS PASSED"
```

**Commit:** `feat(mcp): web-search server (searxng + playwright) with passing connection test`

---

## CP10 — Register web-search + wire into the Host

**Goal:** web-search is registered, granted to admins, and reachable through `/api/chat` with a
working RBAC gate and offline fallback.

**Do:**
- `supabase/migrations/0004_seed_web_search.sql` — insert the tool + idempotent admin grant
  ([supabase-description.md](supabase-description.md) §7).
- Wire `/api/chat`: authorize → connect only granted servers → expose `search_web`/`fetch_page_content`
  → tool-aware `streamText` → close on finish → resilience wrap for offline.
- System prompt: **prefer local knowledge; web search as fallback**.

**Verify:**
- Promote your user to `admin` in Studio; the admin grant runs → ask *"search the web for the latest
  MCP spec"* → the model calls `search_web` then `fetch_page_content`.
- A **non-admin** asking the same gets **no** web tool (RBAC gate).
- `docker compose stop searxng` mid-chat → the reply says the **web search tool is offline** (no
  crash, no raw error).

**Commit:** `feat(host): register web-search, admin default grant, and tool-aware chat`

---

## CP11 — Admin dashboard

**Goal:** manage users and toggle per-user tool access.

**Do:** `/admin/users` and `/admin/tools` with service-role-backed server actions (guarded by
`role='admin'` + `aal2`).

**Verify:** toggle web-search **off** for a user → that user immediately loses the tool in chat;
toggle back **on** → it returns. Non-admins cannot reach `/admin/*`.

**Commit:** `feat(admin): user + tool-access management dashboard`

---

## CP12 — Hardening, security review & README

**Goal:** production-lean, fail-closed, documented.

**Do / checklist:**
- [ ] Fail-closed on every auth/RBAC branch; no default-open paths.
- [ ] Per-tool result caps; `search_web`/`fetch_page_content` size caps enforced.
- [ ] SSRF blocklist verified for `fetch_page_content`.
- [ ] Office/text extraction + non-text catalog-only rule (§5.4) honored.
- [ ] Full error-handling pass (§12): every external `await` wrapped; no raw stack traces to UI.
- [ ] Secrets only in server-only modules; `pnpm build` bundle has **no** service-role key.
- [ ] `.env.example` for `jarvis-app/`, `supabase/`, `mcp-servers/web-search/`.
- [ ] Root `README.md` run instructions (bring up stack → migrations → app → tests).

**Verify:** re-run `tests/auth-flow.test.mjs` and `mcp-connection.test.mjs` (both green); `pnpm build`
succeeds; a fresh clone + README steps reproduce a working stack.

**Commit:** `chore: phase-1 hardening, security review, and README`

---

## CP13 — Admin dashboard, auth & user management (live MCP health)

> Added after the original Phase-1 plan. Recorded in full in
> [implementation-log.md](implementation-log.md) (Checkpoint 13). The SMTP invite/reset flow this
> checkpoint originally shipped was **superseded by CP14** (Zero-Email); the summary below reflects the
> current, post-CP14 shape.

**Goal:** a complete admin dashboard — user roster (create/remove/role), a per-user tool-access
matrix, and **live MCP server health** — all strictly env-driven (no hard-coded URLs, ports, or
health paths).

**Do:**
- `lib/mcp/health.ts` — `healthUrlFor(endpoint)` (swap path → `MCP_HEALTH_PATH`, apply loopback
  rewrite) + `pingActiveServers(supabase)` (parallel, env-timeout, never throws).
- `app/api/admin/health/route.ts` — admin-only (`verifyAdmin`, fail-closed `401`), `force-dynamic` +
  `no-store`; `app/(admin)/admin/use-tool-health.tsx` — client hook polling every 8 s → `HealthPill`.
- `lib/auth/guards.ts` — `verifyAdmin()` (non-redirecting `{ ok }` for API routes).
- Rewrote `(admin)/admin/tools` → `tools-registry.tsx` (live Online/Offline + `role="switch"` activate
  toggle; deactivation never deletes grants); `users` → `users-roster.tsx` (roster + create/remove/
  promote); new `users/[id]/page.tsx` + `user-tools-matrix.tsx` (per-user grant/revoke with live
  health).
- `(admin)/admin/actions.ts` — server actions each **re-verify** `requireAdmin()` before using the
  service-role client; self-demotion / self-removal guards.

**Verify:** `tsc`/`lint`/`build` clean; unauth `/admin/*` → `307 /login`; the health endpoint reports
the web-search server **Online**; the RBAC grant/revoke path proven against the live host code
(`loadActiveServers` + `authorizeServers`).

**Commit:** `feat(admin): dashboard, user management, and live MCP health`

---

## CP14 — Zero-Email pivot (out-of-band provisioning)

> Recorded in full in [implementation-log.md](implementation-log.md) (Checkpoint 14 + follow-ups).

**Goal:** an **air-gapped, Zero-Email** deployment. Remove **all** transactional email; admins
provision users and reset passwords **out-of-band** via a **one-time temporary password** shown once,
followed by a forced password change and mandatory MFA on first login.

**Do:**
- Compose/env — remove all `GOTRUE_SMTP_*` + `GOTRUE_MAILER_URLPATHS_*` (keep
  `GOTRUE_MAILER_AUTOCONFIRM=true`); strip `SMTP_*` / `SITE_URL` / `ORGANIZATION_NAME` and the `resend`
  dependency.
- `supabase/migrations/0005_requires_password_change.sql` — `public.users.requires_password_change`
  (default `true`; backfill existing users → `false`).
- `actions.ts` — `createUser` / `resetUserPassword` mint `generateTempPassword()` and set the flag in
  **both** the DB column and JWT `app_metadata`; shown-once `TempPasswordDialog`. Reset **strips the
  user's TOTP factor(s)** (a verified factor otherwise deadlocks an `aal1` password change).
- `proxy.ts` — force-redirect to `/update-password` from the JWT claim (no DB read at `aal1`);
  session-based `(auth)/update-password/page.tsx`; static admin-contact `forgot-password` page.
- Follow-ups (logged): `0006` FK `ON DELETE CASCADE`; `0007` default tool access (Web Search on by
  default); `0008` immutable per-user display name; isomorphic password-strength policy; sign-out
  clears session-only chat history; admin lockout-recovery runbook.

**Verify:** `build`/`tsc`/`lint` clean; `docker compose config` valid; migrations applied; full
in-browser E2E (temp-password login → `/update-password` → `/mfa/enroll` → `/chat`, and a reset
re-onboarding), plus the admin lockout-recovery block verified against the live admin.

**Commit:** `feat(auth): zero-email out-of-band provisioning with forced password change`

---

## CP15 — Consolidate Web Search state into the central DB

**Goal:** honour the low memory/VRAM constraint by dropping the dedicated web-search Postgres
container and moving its operational state into the central Jarvis DB.

- Remove the `web-search-db` service + `web-search-db-data` volume from `supabase/docker-compose.yml`;
  point `mcp-websearch` at the central `db` (`depends_on: db + searxng`, `DATABASE_URL` →
  `postgres://postgres:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB:-postgres}`).
- Remove `WEB_SEARCH_DB_PASSWORD` from `supabase/.env(.example)`.
- Relocate `mcp-servers/web-search/migrations/0001_state.sql` →
  `supabase/migrations/0010_web_search_state.sql`, rewritten to create a dedicated `websearch` schema
  plus `websearch.fetch_cache` + `websearch.search_audit`.
- Update the web-search server (`src/db.ts`) to qualify its queries with the `websearch.` schema.
- Scrub the "own Postgres container" claim from the descriptions + getting-started docs.

**Verify:**
```powershell
Get-Content .\supabase\migrations\0010_web_search_state.sql -Raw | docker exec -i jarvis-db psql -v ON_ERROR_STOP=1 -U postgres -d postgres
docker compose -f supabase/docker-compose.yml config --quiet   # valid
docker compose up -d --build --remove-orphans                  # drops jarvis-web-search-db
docker volume rm jarvis-supabase_web-search-db-data            # reclaim the orphaned volume
node mcp-servers/web-search/test/mcp-connection.test.mjs        # expect "ALL MCP-CONNECTION ASSERTIONS PASSED"
```

**Commit:** `refactor(web-search): consolidate operational state into central DB`

---

## CP16 — Nullability hardening on the identity/registry tables

**Goal:** a data-validation pass so every column that must always carry a value is `NOT NULL` across
the authentication and web-search tables. Headline fix: `public.users.name` is a **required** field.

- `supabase/migrations/0011_users_name_not_null.sql`:
  - Redefine `handle_new_user()` to insert `name` (from `user_metadata.name`, fallback to email) so
    the mirror never produces a NULL name.
  - Backfill existing NULLs, then `SET NOT NULL` on `users.name`, `users.role`, `users.mfa_enabled`,
    `users.created_at`, and `tools.is_active`.
- App: `createUser` passes `user_metadata: { name }`; regenerate `supabase-types.ts`.
- Left nullable by design: `tools.description`, `websearch.search_audit.result_count`.

**Verify:**
```powershell
Get-Content .\supabase\migrations\0011_users_name_not_null.sql -Raw | docker exec -i jarvis-db psql -v ON_ERROR_STOP=1 -U postgres -d postgres
pnpm -C jarvis-app exec tsc --noEmit   # clean
docker exec -i jarvis-db psql -U postgres -d postgres -c "SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE table_name IN ('users','tools') ORDER BY 1,2;"
```

**Commit:** `fix(db): make users.name required and harden column nullability`

---

## Appendix — Test dependency summary

| Test | Package(s) | Location |
|---|---|---|
| Auth flow (CP5) | `@supabase/supabase-js`, `otplib`, `dotenv` | `tests/auth-flow.test.mjs` |
| MCP connection (CP9) | `@modelcontextprotocol/sdk` | `mcp-servers/web-search/test/mcp-connection.test.mjs` |

> Both scripts are plain Node ESM using `node:assert` — no test runner required. They exit non-zero on
> failure so they can gate a commit or a CI step later.
