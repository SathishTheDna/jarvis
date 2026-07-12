# Jarvis App (MCP Host) — Phase 1 Implementation Plan (v1)

> **Status:** Planning / Design — **not yet in implementation.**
> **Source of Truth:** [jarvis-description.md](jarvis-description.md). Any conflict between this
> document and the master spec must be resolved in favor of the master spec (or by raising a
> question in [temp-claude-questions-and-answers.md](temp-claude-questions-and-answers.md)).
> **Planning questions:** all resolved — see the trace in
> [temp-claude-questions-and-answers.md](temp-claude-questions-and-answers.md).
> **Related docs:** [supabase-description.md](supabase-description.md) (DB tier) and
> [implementation-steps.md](implementation-steps.md) (checkpoint build plan).

---

## 1. Scope of Phase 1

Phase 1 delivers **only the Jarvis App** — the **MCP Host** — plus the local Supabase backend it
depends on for identity and access control. Concretely, Phase 1 ships:

1. A Next.js chat application (the MCP Host + embedded MCP Client) with streaming LLM chat.
2. Local Supabase (self-hosted, Docker) with **GoTrue auth + mandatory TOTP MFA**.
3. The **RBAC data model** in the central Jarvis DB (`users`, `tools`, `user_tool_access`) with Row
   Level Security (RLS) enforcing MFA + least-privilege tool access. Document vectors are **not**
   central — each MCP server owns its own `documents` store (§5.6 / §6).
4. An **Admin Dashboard** to manage users and toggle per-user tool access (binary RBAC).
5. Wiring for the MCP Client to connect to registered MCP servers over **Streamable HTTP**, with a
   **binary authorization gate** applied *before* any tool is exposed to the LLM.
6. A **default Web Search MCP server** (SearXNG-backed, own DB, own Docker service) shipped and
   auto-registered so Jarvis can search the public internet out-of-the-box — as an **independent MCP
   server**, never hardcoded into the Host/AI SDK (§5.7). Local file search remains the priority.

**Explicitly out of scope for Phase 1** (built in later phases, but designed-for here):

- Building the **file/knowledge data-worker servers** (the per-folder ingestion/search servers).
  Phase 1 only consumes them through a registry; a reference/stub server may be used for testing.
  *(Exception: the **Web Search** MCP server above **is** built in Phase 1.)*
- Ingestion of **non-text** media (audio/image/video). Phase 1 catalogs/lists them but never
  interprets or embeds them (see §5.4).
- Horizontal sharding / multi-node scaling (not needed at the stated 1,000s-of-files scale).
- **Server-side chat persistence.** Chat history is session-only in the browser (§6.3); there are no
  conversation/message tables in Phase 1.

---

## 2. Architecture Decision — Frontend/Backend Layout

**Recommendation: a single, combined Next.js App Router application — do NOT split frontend and
backend into separate folders.**

### 2.1 Rationale

The MCP Host is, by definition, an **orchestration layer**: it authenticates the user, checks RBAC,
discovers MCP server capabilities, calls the LLM, and relays tool calls. All of that *must* run
server-side (to keep API keys and the service-role key off the client). Next.js App Router already
gives us a first-class server tier via **Route Handlers** (`app/api/**/route.ts`) and **Server
Actions**, which is exactly the pattern the Vercel AI SDK is designed around (`streamText` inside a
Route Handler, `useChat` on the client).

The "real" backend of Jarvis is *not* the Next.js app — it is the set of **out-of-process Docker
services**: Supabase (Postgres/GoTrue/Storage/Studio) and the MCP data-worker servers. Those are
already cleanly separated by process and network boundary. Adding a *second* Node/HTTP service just
to hold API routes would duplicate auth handling, add a CORS surface, add another deployable, and
fragment the AI SDK streaming pipeline — all cost, no benefit at this scale. This keeps the codebase
**lean and context-efficient**, which is a stated goal.

We still keep a **clean internal separation of concerns** inside the one app (see §4.2): UI in
`app/` + `components/`, server logic in `lib/server/**` and route handlers, and a hard rule that
secrets and the Supabase **service-role** client live only under server-only modules.

> If a dedicated backend is ever required (e.g., a long-running ingestion coordinator, or exposing
> Jarvis APIs to non-web clients), it is added later as its own top-level folder
> (`services/…`) — the monolith does not block that.

### 2.2 When we would revisit this

- If chat throughput requires a dedicated streaming service separate from the UI deploy.
- If enterprise deployment mandates the Host API be reachable independently of the web UI.

Neither applies to Phase 1.

---

## 3. Directory Structure

> **Naming (confirmed):** the Host lives in **`jarvis-app`** (hyphen, no space), with `mcp-servers/`
> and `supabase/` at the root. Each MCP server additionally runs its **own dedicated
> Postgres/pgvector container** (Q4 = A) for its `documents` vectors — declared as a **service in the
> shared `supabase/docker-compose.yml`** (no per-server compose file); the central `supabase/` stack
> holds only identity + registry + RBAC.

### 3.1 Repository root (`c:\dev\Hobby\jarvis\`)

```text
jarvis/
├── jarvis-app/                 # Phase 1: the MCP Host (Next.js chat app)  ← primary focus
├── mcp-servers/                # One subfolder per MCP server (each owns its DB + Docker service)
│   ├── web-search/             # Phase 1: default Web Search server (SearXNG + scrape → markdown)
│   │   ├── src/                # MCP server (search_web, fetch_page_content)
│   │   │                       # operational state (fetch_cache, search_audit) lives in the
│   │   │                       # central DB `websearch` schema — no own container
│   │   ├── Dockerfile
│   │   └── .env
│   └── file-knowledge/         # Phase 2/3: local RAG server — watches files/, embeds → central corpora.documents
│       ├── src/                # single MCP `search` tool + chokidar ingestion + GET /internal/corpora
│       ├── files/              # Root Folder = host bind-mount (git-ignored); each subfolder = one corpus
│       └── Dockerfile          # Service in supabase/docker-compose.yml (storage in jarvis-db `corpora` schema)
├── supabase/                   # Self-hosted Supabase + searxng + web-search services
│   ├── docker-compose.yml      # Central stack + searxng + mcp-websearch + its postgres
│   ├── .env                    # Stack secrets (git-ignored)
│   ├── searxng/                # SearXNG settings.yml (format=json enabled)
│   └── migrations/             # Versioned SQL (schema + RLS + web-search registration)
├── jarvis-description.md       # Master spec (source of truth)
├── jarvis-app-description.md   # This document
├── supabase-description.md     # Supabase / DB tier architecture
├── implementation-steps.md     # Checkpoint-by-checkpoint build plan
├── temp-claude-questions-and-answers.md
├── README.md
└── LICENSE
```

**Principle:** every MCP server gets its own folder under `mcp-servers/` and maps to exactly **one
Root Folder** of data — the "One Server = One Folder" rule (§5.1). The Host never contains
server-specific ingestion logic.

### 3.2 Inside `jarvis-app/` (Next.js App Router)

```text
jarvis-app/
├── app/
│   ├── (auth)/                     # Public auth routes (no session required)
│   │   ├── login/page.tsx
│   │   ├── forgot-password/page.tsx # Guidance: contact an admin (Zero-Email, no self-service)
│   │   ├── update-password/page.tsx # Forced set-password for temp-password users (session-based)
│   │   ├── mfa/page.tsx            # TOTP challenge (aal1 → aal2 step-up)
│   │   └── mfa/enroll/page.tsx     # Mandatory TOTP enrollment for new users
│   ├── (app)/                      # Protected app shell (requires aal2 session)
│   │   ├── chat/page.tsx           # Main chat UI (useChat; sessionStorage history + New Chat)
│   │   └── layout.tsx              # Guards session + MFA, renders nav
│   ├── (admin)/                    # Admin-only area (role = 'admin' + aal2)
│   │   └── admin/
│   │       ├── page.tsx            # Dashboard landing (Users + Tools cards)
│   │       ├── actions.ts          # Server actions (role, create, remove, reset, tool access)
│   │       ├── temp-password-dialog.tsx # One-time temp-password reveal modal (copy-to-clipboard)
│   │       ├── users/page.tsx      # Roster: create user, promote/demote, remove
│   │       ├── users/[id]/page.tsx # Per-user tool matrix + reset-password action (+ live health)
│   │       └── tools/page.tsx      # MCP registry + real-time Online/Offline health
│   ├── api/
│   │   ├── admin/health/route.ts   # Admin-only live MCP health ping (polled by dashboard)
│   │   └── chat/route.ts           # streamText handler: auth+RBAC gate → LLM → MCP tools
│   ├── layout.tsx
│   └── globals.css
├── components/
│   ├── chat/                       # Message list, composer, tool-call render, "New Chat" reset
│   ├── auth/                       # Login, MFA enroll/challenge forms
│   ├── admin/                      # User & tool management UI
│   └── ui/                         # shadcn/ui primitives
├── lib/
│   ├── supabase/
│   │   ├── client.ts               # createBrowserClient (anon key)
│   │   ├── server.ts               # createServerClient (per-request, cookie-bound)
│   │   └── admin.ts                # service-role client (server-only, RBAC/admin writes)
│   ├── mcp/
│   │   ├── registry.ts             # Load active servers from public.tools
│   │   ├── client.ts               # createMCPClient per server (Streamable HTTP)
│   │   ├── authorize.ts            # Binary RBAC gate: filter servers/tools by user access
│   │   └── resilience.ts           # Graceful offline/timeout → injected status message (§12)
│   ├── ai/
│   │   ├── provider.ts             # Provider-agnostic model resolution via env (CHAT/EMBEDDING_MODEL_ID)
│   │   └── context.ts              # Context-window guardrail: summarize old turns (CHAT_MODEL_CONTEXT_LENGTH budget)
│   └── auth/
│       └── guards.ts               # getClaims()/aal helpers for RSC + route handlers
├── middleware.ts                   # Session refresh + route protection (Supabase SSR proxy)
├── supabase-types.ts               # Generated DB types
├── .env.local                      # App secrets (git-ignored)
├── package.json
├── tsconfig.json
├── next.config.ts
└── tailwind.config.ts
```

---

## 4. Technology Stack

| Concern | Choice | Notes |
|---|---|---|
| Framework | **Next.js (App Router, latest stable)** | Route Handlers + Server Actions for the Host. |
| Language | **TypeScript (strict)** | End-to-end types incl. generated DB types. |
| AI orchestration | **Vercel AI SDK 7.x** (`ai`) | `streamText`, `useChat`; provider-agnostic. |
| Chat model | **Gemini 3 Flash Preview via OpenRouter** (default) | Selected by env `CHAT_MODEL_ID`; swap without code change. |
| Embeddings | **`openai/text-embedding-3-large` — `vector(3072)`** | The Host holds the single `OPENROUTER_API_KEY` and exposes a token-gated embed proxy (`POST /api/internal/embed`); the file-knowledge container has no key and routes every embedding through it. Model set by `EMBEDDING_MODEL_ID`. Chunking: 512 tokens / 50 overlap. |
| MCP client | **`@ai-sdk/mcp`** (Streamable HTTP transport) | HTTP for prod; stdio only for local dev of a server. |
| Auth / DB / Storage | **Self-hosted Supabase — full bundle** (GoTrue, Postgres 17+, pgvector, Storage, Studio, Kong, Realtime) | Docker Compose on Windows + Docker Desktop (WSL2, 8GB). |
| Supabase client | **`@supabase/supabase-js`** + **`@supabase/ssr`** | Cookie-based SSR sessions. |
| Text extraction | **`mammoth` (docx), SheetJS `xlsx`** + native `md`/`txt` | Office text extracted locally (Q8b); audio/image/video catalogued only. |
| Web search engine | **SearXNG** (self-hosted, `format=json`) | Zero-cost private metasearch; internal Docker service; not exposed publicly. |
| Web scraping | **Playwright** + `@mozilla/readability` + `turndown` | Renders a chosen URL and converts bloated HTML → clean, token-efficient Markdown. |
| Validation | **Zod** | Tool schemas, form/input validation at boundaries. |
| UI | **Tailwind CSS + shadcn/ui** | Lean, accessible primitives; no heavy design system. |
| Package manager | **pnpm** + Node LTS (`.nvmrc` + `engines`) | pnpm workspaces ready for a future monorepo. |

---

## 5. MCP Architecture Review & Validation

This section is the requested "is it architecturally perfect for a 2026 enterprise?" review of the
**One Server = One Folder** model, the **Host↔Client** relationship, **context-bloat** prevention,
and the **binary RBAC** model.

### 5.1 One Server = One Folder — verdict: sound, with refinements

The pattern maps cleanly onto MCP's own **Roots** concept (a server declares the filesystem boundary
it operates in). Grouping data into one "Project Bucket" per server makes permissioning a single
binary decision per user per bucket, which is exactly what enterprise RBAC wants. Keep it.

**Refinements adopted in this plan:**

- The Host treats each server as an **opaque capability provider** discovered from the DB registry
  (`public.tools`), never by hard-coded URLs in code. Env `MCP_SERVERS` is only a one-time bootstrap
  seed for the registry, never the runtime source.
- Servers expose **narrow, typed tools** (e.g. `search`, `list`, `get_metadata`) rather than generic
  file access, so the LLM is handed a small, stable tool surface per authorized bucket.
- **Read-only integrity:** servers advertise only `read`/`list` style tools (Method Filters per spec
  §6). The Host additionally refuses non-read tools from primary knowledge sources.

### 5.2 Host ↔ Client relationship — verdict: correct

- The **Host** (this Next.js app) owns the session, user identity, RBAC, and the LLM call.
- The **Client** (embedded in the Host, `@ai-sdk/mcp`) performs the initialize handshake, negotiates
  capabilities, and adapts MCP tools into AI SDK tools.
- One `createMCPClient` per authorized server per request-scope; clients are **closed** when the
  stream finishes (`onFinish`/`finally`) to avoid leaks.
- **Trust posture:** because servers are local/enterprise-operated they are relatively trusted, but
  we still adopt **tool-definition fingerprinting** (`fingerprintTools` + `detectToolDrift`) to
  detect "rug pull"/tool-poisoning drift — cheap insurance for a 2026 enterprise audit trail.

### 5.3 Preventing "Context Bloating" — the core design rule

Context bloat is prevented at **four** layers, in order:

1. **RBAC gate first (before discovery).** For each request we compute the user's authorized
   `tool_id` set from `user_tool_access`. Only those servers are even connected. Default access is
   **zero** (least privilege), so an unconfigured user sends *no* tools to the model at all.
2. **Explicit tool schemas, not blanket discovery.** The Client pulls only the tools we name via
   `mcpClient.tools({ schemas: … })`. We do **not** dump every server tool into the prompt.
3. **Retrieval, not raw dumps.** Servers return **top-k semantically-ranked chunks** (pgvector HNSW),
   never whole files/folders. The LLM sees compact, relevant context.
4. **Result/space budgeting.** Per-tool result caps (max chunks, max chars) and read-only method
   filters keep any single tool response bounded.
5. **Chat-history guardrail (client).** Because history is session-only and re-sent each turn, the
   client enforces a `CHAT_MODEL_CONTEXT_LENGTH` budget (the model's full window, minus reserved
   output tokens and a safety margin): older turns are **condensed into a running summary**
   (not hard-truncated) while recent turns stay verbatim; a **"New Chat"** control hard-resets it (§6.3).

This keeps the model's working context proportional to the *query*, not to the size of the corpus —
essential and fully adequate at the stated **1,000s of files** scale.

### 5.4 Text-only in Phase 1 — media handling rule

Root folders will contain mixed media (`md`, `txt`, `doc/docx`, `xls/xlsx`, plus audio/image/video).
For Phase 1:

- **Ingested & embedded (Q8b):** native `md`/`txt` **plus locally-extracted text from `doc/docx`
  (mammoth) and `xls/xlsx` (SheetJS)**. Extraction runs entirely on the server; no cloud conversion.
- **Catalogued but not interpreted:** non-text media is *listed* (filename, path, type, size) so
  Jarvis can **tell the user where the file lives / which repo/folder to check out**, but it must
  **refuse to interpret** its contents. No transcription, OCR, or vision in Phase 1.
- Enforcement: the ingestion/search tools filter by MIME/extension; the Host system prompt instructs
  Jarvis to point to non-text assets by location only.

### 5.5 Binary RBAC model — verdict: correct, enforced in depth

- **Principle of least privilege:** tools are opt-in per user via `user_tool_access`, with one
  exception — tools flagged `default_access` (currently **Web Search**) are auto-granted to every
  user at creation and may be explicitly revoked by an admin (enabled by default, unless disabled).
- **Defense in depth (two independent checks):**
  1. **App layer:** the `/api/chat` handler resolves authorized `tool_id`s and only connects/exposes
     those servers (fail-closed if the check errors).
  2. **Protocol + data layer:** each server owns its `documents` store and is reachable **only** via
     its `search` MCP tool (§5.6), so an unauthorized bucket is never connected — the Host has no
     direct path to another server's vectors, and each server enforces read-only method filters.
- **MFA-gated:** every protected surface requires `aal2` (§7), so RBAC decisions are only made for
  fully-authenticated sessions.

### 5.6 Retrieval path — RESOLVED: MCP-only, central partitioned store

**Decision (Q3 = A, Q4):** the Host retrieves **exclusively through each server's `search` MCP
tool** and never queries a documents table directly. The file-knowledge server exposes a **single**
`search` tool over **all** knowledge bases; document vectors live centrally in `corpora.documents`
(HASH-partitioned on `corpus`) in the Jarvis DB, reached by the server as the least-privilege
`corpora_worker` role. The Host binds the caller's granted corpora out-of-band per request (the
`x-jarvis-corpora` header); the LLM sees one tool and can never widen the corpus set.

Consequences adopted in this plan:

- **Data manifests:** each corpus row advertises a description at the initialize handshake so the
  model can route intelligently, without ever naming corpora itself.
- **Lazy loading:** the Host does not fan out to every server. Guided by grants + the user's prompt,
  only authorized `search` is invoked; zero granted corpora ⇒ the endpoint is not connected at all.
- **Auditability:** all retrieval flows through the protocol, giving a clean, uniform audit trail and
  a single place to enforce read-only method filters and out-of-band corpus scoping.

> **Isolation (Q4 = A):** "own database instance" means a **separate Postgres/pgvector container per
> MCP server** — strongest isolation, each server fully self-contained with a clean teardown. This
> shapes the Docker topology (one db service per server) but not the Host-side design above.

### 5.7 Default Web Search MCP server (SearXNG) — Phase 1

Jarvis ships with a **default web-search capability**, built as an **independent MCP server**
(`mcp-servers/web-search/`) — **never** hardcoded into the Vercel AI SDK or the Next.js Host. This
preserves the architectural boundary and the Sovereignty Mandate: web egress happens only through a
**self-hosted SearXNG** instance, and the Host reaches the capability only through MCP tools, exactly
like any other server.

**Priority rule:** local file/knowledge search remains the **priority**. The Host system prompt
instructs Jarvis to prefer authorized local knowledge tools and to use web search when local data is
insufficient or the query concerns current/external information.

**Two-stage, two-tool design (context-engineering):** to prevent context bloat the server exposes two
narrowly-scoped tools with precise JSON schemas so the model knows exactly *when to search* vs.
*when to read*:

| Tool | Input (Zod/JSON schema) | Output | Purpose |
|---|---|---|---|
| `search_web` | `{ query: string, max_results?: int (1–10, default 5) }` | Array of `{ title, url, snippet }` only | **Discovery.** Calls SearXNG (`format=json`); returns compact snippets only — no page bodies. |
| `fetch_page_content` | `{ url: string (http/https) }` | `{ url, markdown }` (bounded length) | **Reading.** Scrapes one chosen URL with Playwright, extracts main content (`@mozilla/readability`), converts HTML → clean Markdown (`turndown`). |

**Flow:** `search_web` first (cheap, aggregated snippets) → the model picks the most relevant
result(s) → `fetch_page_content` on the specific URL(s) it wants to read in full. Result sizes are
capped (max results, max markdown chars) to keep responses token-efficient.

**Own database (Q4 = A):** the web-search server runs its **own** Postgres container holding only
lightweight operational state — an optional `fetch_cache` (24 h TTL) and a `search_audit` log — never
a corpus of embeddings (see [supabase-description.md](supabase-description.md) §6). It is fully
functional with these tables empty.

**Registration & default access:** a migration **auto-registers** the server in `public.tools`
(`name='Web Search'`, `endpoint_url='http://mcp-websearch:3010/mcp'`,
`root_folder_path='web://searxng'`, with a data-manifest `description`). A trigger / bootstrap grants
it to every `admin` in `user_tool_access`, so it is **ON out-of-the-box** once the first admin is
promoted (§8; [supabase-description.md](supabase-description.md) §7). Non-admins still start with zero
tools.

**Graceful offline (see §12):** if SearXNG or the web-search server is unreachable, the Host's MCP
handshake catches it and injects a controlled `{ status: "unavailable", tool: "web-search",
reason: "offline" }` status into the LLM context (e.g. *"The web search tool is currently offline"*)
instead of crashing or surfacing a raw network error.

---

## 6. Data Model — Phase 1

The data model is split across two tiers per the resolved decisions (§5.6):

### 6.1 Central Jarvis DB (the `supabase/` stack)

Holds **identity, registry, and RBAC only** — no document vectors, no chat history:

- `public.users` — verbatim from master spec §4.1 (`role ∈ {admin,user}`, `mfa_enabled`).
- `public.tools` — the MCP registry (server name, `endpoint_url`, root folder, `is_active`, plus a
  human/LLM-facing `description` used as the data manifest).
- `public.user_tool_access` — the binary RBAC junction (verbatim §4.3).

> **Schema change vs. master spec:** `public.documents` is **removed** from the central DB. It now
> lives inside each MCP server's own Postgres/pgvector container (§6.2). The master
> [jarvis-description.md](jarvis-description.md) §4.4 has been updated to reflect this relocation and
> the `vector(3072)` dimension.

### 6.2 Central vector store (`corpora.documents`)

The file-knowledge server stores **all** knowledge bases in one table in the **central Jarvis DB**,
HASH-partitioned on `corpus` (Phase 3 supersedes the earlier per-server-container design):

```sql
-- Lives in the central Jarvis DB, schema `corpora`; reached as role `corpora_worker`.
CREATE TABLE corpora.documents (
  corpus    text NOT NULL,                -- = top-level folder name (the KB)
  id        uuid NOT NULL DEFAULT gen_random_uuid(),
  content   text NOT NULL,                -- chunk text, or a descriptor for a media file
  metadata  jsonb,                        -- { corpus, subPath, filename, mime, kind: 'text' | 'media' }
  embedding extensions.vector(3072),      -- via the Host embed proxy (media rows embed the descriptor)
  PRIMARY KEY (corpus, id)
) PARTITION BY HASH (corpus);
CREATE INDEX ON corpora.documents USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops);
```

The `corpus` column scopes every row to its KB; `search` filters `WHERE corpus = ANY($1)` from the
out-of-band header. The Host never reads this table directly — only via the server's `search` tool.
(The web-search server likewise keeps its operational state in the central DB `websearch` schema, so
no MCP server runs its own database container anymore.)

### 6.3 Chat history — session-only, no DB  (Q2 = b)

There are **no** `conversations`/`messages` tables. Chat history lives in the browser
`sessionStorage`: it survives an accidental refresh but is wiped when the tab closes. A **"New Chat"**
control clears state for an irreversible clean slate. A `CHAT_MODEL_CONTEXT_LENGTH` guardrail condenses old
turns into a running summary rather than hard-truncating (§5.3). This keeps conversation data off
server disk entirely (sovereignty); only the transient transmission to the model for inference leaves
the browser.

### 6.4 RLS policies (central DB — MFA + RBAC)

- **MFA everywhere:** a `restrictive` policy requiring `auth.jwt()->>'aal' = 'aal2'` on every
  user-facing table, so no data is reachable at `aal1`.
- **Self-access:** a user may read their own `public.users` row and their `user_tool_access` grants.
- **Admin writes** (`tools`, `user_tool_access`, role changes) go through the **service-role** client
  from server-only code, guarded by a verified `role = 'admin'` + `aal2` check.

---

## 7. Authentication & Mandatory MFA — Implementation Plan

Uses Supabase GoTrue (self-hosted) + `@supabase/ssr`. MFA is **mandatory for all users**
(spec §3), enforced with the `aal2` assurance level.

1. **SSR clients:** browser client (anon key), per-request server client (cookie-bound), and a
   server-only **service-role** client for privileged writes.
2. **Session refresh proxy:** `proxy.ts` calls `getClaims()` to refresh tokens and gate routes;
   never trust `getSession()` for authorization. It also force-redirects users whose
   `app_metadata.requires_password_change` is `true` to `/update-password`.
3. **Sign-in (aal1):** email + password via GoTrue.
4. **Mandatory TOTP enrollment:** if a signed-in user has **no verified TOTP factor**, force-redirect
   to `/mfa/enroll` (`mfa.enroll` → show QR/secret → `mfa.challenge` + `mfa.verify`). No app access
   until enrolled.
5. **MFA challenge (aal1 → aal2):** on each new session, if `getAuthenticatorAssuranceLevel()` shows
   `nextLevel = 'aal2'` and `currentLevel = 'aal1'`, redirect to `/mfa` for a TOTP code, then
   `refreshSession()`.
6. **Enforcement in depth:**
   - *App:* protected layouts + `/api/chat` require `aal2` (fail-closed redirect to `/mfa`).
   - *DB:* the `restrictive aal2` RLS policies above.
7. **Identity sync:** a trigger/first-login upsert creates `public.users` from `auth.users`
   (`role` defaults to `'user'`, `mfa_enabled = true`).
8. **Short session lifetime (Q6):** GoTrue is configured with a short **access-token TTL**
   (`JWT_EXPIRY = 3600s` / 1h, tunable) and **refresh-token rotation + reuse detection**, so a
   compromised access token is short-lived and a stolen refresh token is invalidated on reuse. The
   middleware silently refreshes valid sessions via `getClaims()`.

---

## 8. RBAC & Admin Dashboard — Implementation Plan

1. **Roles:** `public.users.role ∈ {admin, user}`. **First admin (Q10):** created by **manual
   promotion in Supabase Studio** — the first user signs up as `user`, then the environment owner
   edits their `role` to `admin` in the `users` table. No seeding code.
2. **Admin UI (`/admin`):** admin-only (verified `role='admin'` + `aal2`). A dashboard landing with
   two polished menus:
   - **Users page:** roster of all identities (service-role read) with quick actions — **create user**
     (`auth.admin.createUser` with `email_confirm: true` → shows a **one-time temporary password**),
     **promote/demote** role (self-demotion lockout guard), and **remove** (`deleteUser`). Clicking a
     row opens a **per-user tool matrix** (`/admin/users/[id]`) that also has a **reset-password**
     action (`auth.admin.updateUserById` → fresh temporary password).
   - **Tools page:** the MCP registry (`public.tools`) with **real-time Online/Offline** health
     pinging (backend polls each container's `MCP_HEALTH_PATH`, default `/healthz`, via
     `/api/admin/health`) and a per-server **activate/deactivate** kill switch that flips `is_active`
     only — it never deletes per-user grants.
   - **Per-user access:** the binary RBAC switch (`user_tool_access`) lives on the user detail page.
3. **Enforcement:** all admin mutations run server-side via the service-role client behind an
   authorization guard (`requireAdmin`); the client UI never holds the service-role key.
4. **Runtime authorization:** `lib/mcp/authorize.ts` resolves the caller's authorized `tool_id`s and
   is the single choke point used by `/api/chat` before any MCP client is created.
5. **Forced-password + MFA guardrail (Zero-Email):** users created or reset by an admin get
   `requires_password_change = true` (in `public.users` and mirrored into JWT `app_metadata`). The
   proxy force-redirects them to `/update-password`; after they set their own password the flag is
   cleared and they fall through to mandatory TOTP enrollment/challenge (`requireAal2`) before any
   chat access, starting with the **default-access** tools only (Web Search is granted to everyone;
   all other tools are opt-in). `/forgot-password` is purely
   informational — it directs users to an admin.
6. **All config is env-driven** — `MCP_HEALTH_PATH` and Supabase URLs/keys are never hard-coded.

---

## 9. Step-by-Step Implementation Plan (execution order)

> All planning questions are resolved (see Appendix A). Each step is independently testable.

**A. Local backend (central Supabase)**
1. Scaffold `supabase/` from the **full** official Docker Compose bundle (Postgres 17 + pgvector,
   GoTrue, Storage, Studio, Kong, Realtime); generate stack secrets into `supabase/.env`.
2. Configure GoTrue: email/password + **TOTP MFA**, short access-token `JWT_EXPIRY` (1h) +
   refresh-token rotation & reuse detection (§7).
3. Migration `0001_schema.sql` (central DB only): `users`, `tools` (with manifest `description`),
   `user_tool_access`. **No** `documents`/`conversations`/`messages` centrally (§6).
4. Migration `0002_rls.sql`: restrictive `aal2` MFA + self-access + RBAC policies (§6.4).
5. Migration `0003_triggers.sql`: identity-sync trigger (`auth.users` → `public.users`). First admin
   is promoted manually in Studio (§8) — no seeding code.

**B. App scaffold (`jarvis-app/`)**
6. `pnpm create next-app` (App Router, TS, Tailwind); add `.nvmrc` + `engines`; add shadcn/ui, `ai`,
   `@ai-sdk/mcp`, the OpenRouter provider (`@openrouter/ai-sdk-provider`, used for **both** chat and
   embeddings), `@supabase/supabase-js`, `@supabase/ssr`, `zod`, `mammoth`, `xlsx`.
7. Add Supabase clients (`lib/supabase/*`) and `middleware.ts` session proxy.
8. Generate `supabase-types.ts` from the local DB.

**C. Auth + MFA**
9. Build `/login`, `/mfa/enroll`, `/mfa` and the protected `(app)` layout guard (§7).
10. Verify: unauthenticated → login; authenticated-no-TOTP → forced enroll; aal1 → challenge; aal2 →
    chat. Confirm RLS blocks data at aal1 and that sessions expire per `JWT_EXPIRY`.

**D. Chat + LLM (session-only history)**
11. Add `lib/ai/provider.ts` (model resolved from `CHAT_MODEL_ID`/`EMBEDDING_MODEL_ID`) and
    `lib/ai/context.ts` (summarization guardrail).
12. Build `/api/chat` (`streamText`) and the `useChat` UI backed by `sessionStorage`; add the
    **"New Chat"** reset control; stream a plain LLM reply end-to-end (no tools yet).
13. Enforce the `CHAT_MODEL_CONTEXT_LENGTH` guardrail (condense old turns) and verify graceful handling of
    provider/model errors (§12).

**E. MCP wiring + default Web Search server**
14. Add `lib/mcp/registry.ts`, `client.ts`, `authorize.ts`, `resilience.ts`.
15. In `/api/chat`: resolve authorized `tool_id`s → connect only those servers via Streamable HTTP →
    expose typed tools (data manifests) → run tool-aware `streamText` → close clients on finish.
16. Add tool-definition fingerprint/drift check (§5.2) and **graceful offline handling** (§12):
    unreachable/timed-out servers inject a controlled status message instead of throwing.
17. Add the **SearXNG** service to `docker-compose.yml` (`format=json` enabled, internal-only).
18. Build the **Web Search MCP server** (`mcp-servers/web-search/`, §5.7): its operational state
    (`fetch_cache`, `search_audit`) lives in a dedicated `websearch` schema in the central DB
    (`supabase/migrations/0010_web_search_state.sql`, no own container); `search_web` (SearXNG) and
    `fetch_page_content` (Playwright → Readability → Turndown) tools with strict Zod schemas.
19. Register web-search in `public.tools` (migration) and grant it to admins in `user_tool_access`
    (§8); verify the binary RBAC gate (zero tools when unauthorized) and the offline path (stop
    SearXNG mid-chat → user sees a clean "web search offline" message).

**F. Admin**
20. Build `/admin/users` and `/admin/tools` with service-role-backed server actions (§8).
21. Verify a toggle in `user_tool_access` immediately changes which tools reach the model.

**G. Hardening**
22. Fail-closed checks on every auth/RBAC branch; per-tool result caps; Office/text extraction +
    non-text catalog-only filter (§5.4); web-search result/markdown caps + SSRF blocklist; full
    error-handling pass (§12); security review (§11); `.env.example` files; README run instructions.

---

## 10. Environment Variables (Phase 1)

`jarvis-app/.env.local` (git-ignored; an `.env.example` ships without secrets):

```bash
# --- Supabase (local, self-hosted) ---
NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-local-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-local-service-role-key   # SERVER-ONLY, never exposed to client

# --- AI models (chat + embeddings both via OpenRouter, provider-agnostic via Vercel AI SDK) ---
OPENROUTER_API_KEY=...
# Chat model + its token budget. The context window is shared by input AND output,
# so the app reserves output tokens and summarizes old turns to fit the remainder.
CHAT_MODEL_ID=google/gemini-3-flash-preview
CHAT_MODEL_CONTEXT_LENGTH=1048576    # gemini-3-flash-preview 1M-token context window
CHAT_MODEL_MAX_OUTPUT_TOKENS=65536   # reserved for the reply / generation cap
# Embedding model: input token limit (ingestion chunking bound) + output vector size.
EMBEDDING_MODEL_ID=openai/text-embedding-3-large
EMBEDDING_MODEL_MAX_INPUT_TOKENS=8191  # max tokens accepted per embed request
EMBEDDING_MODEL_DIMENSIONS=3072        # vector size; MUST match pgvector vector(N) in every MCP DB

# --- MCP registry bootstrap (seed only; runtime source is public.tools) ---
MCP_SERVERS=[{"name":"web-search","url":"http://mcp-websearch:3010/mcp"}]

# --- Web Search server env lives in mcp-servers/web-search/.env, e.g.: ---
# SEARXNG_URL=http://searxng:8080
# DATABASE_URL=postgres://postgres:pass@db:5432/postgres   # central DB, `websearch` schema
# FETCH_MAX_CHARS=8000        # cap on returned markdown per page
# SEARCH_MAX_RESULTS=10
```

> Access-token lifetime and refresh-token rotation are configured in `supabase/.env`
> (`JWT_EXPIRY`, GoTrue refresh settings), not here.

---

## 11. Security Considerations (OWASP-aware)

- **Secrets isolation:** service-role key and provider keys only in server-only modules; never in
  client bundles or `NEXT_PUBLIC_*`.
- **Fail-closed authz:** any error while resolving RBAC/MFA denies access rather than defaulting open.
- **Defense in depth:** app-layer RBAC + DB RLS both enforce access independently.
- **SSRF:** MCP HTTP transport `redirect` defaults to `error`; only registry-approved server origins
  are contactable. The **web-search** `fetch_page_content` tool is SSRF-hardened: it accepts only
  `http`/`https` URLs and **blocks private, loopback, link-local, and cloud-metadata ranges**
  (e.g. `127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`) so the scraper cannot be
  steered at internal services.
- **Prompt injection / tool poisoning:** untrusted tool descriptions are not blindly trusted;
  fingerprint/drift detection on tool definitions; read-only method filters on knowledge sources.
- **Sovereignty (accepted tradeoff):** per Q1, corpus text leaves the local environment only for
  **embeddings and inference**. Both are brokered by the **Host** (which alone holds the single
  OpenRouter key); the file-knowledge MCP container has **no key and no external egress** and reaches
  the provider only through the Host's token-gated embed proxy. Provider no-logging / zero-data-
  retention routing is enforced. Everything else — credentials, metadata, vectors, files — stays
  local. Local embeddings can be swapped in via `EMBEDDING_MODEL_ID` with no code change.
- **Resilience / no silent failure:** all external calls (LLM, embeddings, MCP servers, DB) are
  wrapped so failures surface as controlled messages, never raw stack traces or hangs (§12).
- **Input validation:** Zod at all boundaries (tool args, forms, admin mutations).

---

## 12. Resilience & Graceful Error Handling

Jarvis must **never** crash the chat, hang, or leak a raw stack trace/timeout to the user. Every
external dependency is treated as fallible and handled explicitly.

### 12.1 Graceful offline MCP tools (explicit requirement)

If an authorized MCP server is **offline, unreachable, or times out**, the Host must not throw into
the UI. Instead:

- **Bounded connect/call:** each MCP client uses a connect + per-call **timeout** and `maxRetries`
  only for safe/idempotent read tools; failures are caught in `lib/mcp/resilience.ts`.
- **Inject a controlled status, not an error:** the failure is converted into a short, structured
  tool result (e.g. `{ status: "unavailable", tool: "web-search", reason: "offline" }`) that is fed
  back into the model's context. The LLM then **naturally informs the user** — e.g. *"The web search
  tool is currently offline, so I can't look that up right now."* This applies equally to a downed
  **SearXNG** container (the web-search server reports the dependency as unavailable) and to a downed
  MCP server (the Host's handshake try/catch reports it).
- **Degrade, don't abort:** if one of several authorized servers is down, the others still answer;
  the run continues with the remaining tools. Only if *all* required tools are down does Jarvis say so.
- **No hallucinated data:** the injected status explicitly states that **no data** was returned, so
  the model must not fabricate contents for the offline source.
- **Observability:** offline events are logged server-side (server name, reason, timestamp) for the
  enterprise audit trail without exposing internals to the client.

### 12.2 General error-handling policy

| Failure surface | Handling |
|---|---|
| **LLM / embedding provider** (rate limit, 5xx, timeout) | Catch in the route handler; stream a friendly assistant message; retry only idempotent calls; surface a toast, never a stack trace. |
| **MCP tool call** | §12.1 — controlled status injected into context; client always `close()`d in `finally`. |
| **Supabase / DB** (auth, RLS, connection) | Fail **closed** for authorization; user-facing "couldn't verify access, please re-authenticate"; log details server-side. |
| **Auth / MFA edge cases** | Redirect to the correct step (`/login`, `/mfa/enroll`, `/mfa`) instead of 401/403 dead-ends. |
| **Context overflow** | `CHAT_MODEL_CONTEXT_LENGTH` guardrail summarizes old turns before the provider rejects the request (§5.3). |
| **Ingestion/extraction** (unsupported/corrupt file) | Skip-and-log; the file is catalogued as "unindexed", never crashes the watcher. |
| **Client/UI** | React error boundaries around chat/admin; a failed message can be retried without losing the session. |

**Principles:** fail-closed for security, fail-soft for availability; every `await` to an external
system is wrapped; user-facing copy is human, internals are logged, secrets are never echoed.

---

## 13. Open Decisions

**None — all planning questions are resolved** (full trace in
[temp-claude-questions-and-answers.md](temp-claude-questions-and-answers.md); decision log in
Appendix A). Q1 confirmed chat **and** embeddings both route through OpenRouter via the Vercel AI SDK
(OpenRouter now exposes an embeddings API, so no separate OpenAI key is needed); Q4 confirmed a
separate Postgres/pgvector container per MCP server.

---

## Appendix A — Resolved Decisions Log (Q&A trace)

| # | Decision |
|---|---|
| Q1 | Cloud embeddings accepted as "inference" (Phase 1). **Chat and embeddings both route through OpenRouter via the Vercel AI SDK** (OpenRouter exposes an embeddings API → single `OPENROUTER_API_KEY`, no separate OpenAI key). Chat = `google/gemini-3-flash-preview` (ZDR-enforced); embeddings = `openai/text-embedding-3-large` (`vector(3072)`); chunking 512 tokens / 50 overlap; models via `CHAT_MODEL_ID`/`EMBEDDING_MODEL_ID`. |
| Q2 | **No** server-side chat persistence. Session-only history in `sessionStorage`; "New Chat" reset; `CHAT_MODEL_CONTEXT_LENGTH` summarization guardrail. `conversations`/`messages` dropped. |
| Q3 | Retrieval **only** via each server's `search` MCP tool; Host never queries documents directly. Data manifests + lazy loading. |
| Q4 | Naming confirmed (`jarvis-app`, `mcp-servers/`, `supabase/`). Each MCP server runs its **own dedicated Postgres/pgvector container** (option A — strongest isolation) holding its `documents`; central DB keeps only identity + registry + RBAC. |
| Q5 | Provider-agnostic via Vercel AI SDK; model choice entirely in env. |
| Q6 | MFA strictly enforced (`aal2` for all); short access-token TTL (1h) + refresh rotation. |
| Q7 | Full Supabase Docker bundle (incl. Studio); Windows + Docker Desktop (WSL2, 8GB). |
| Q8 | Office text extraction **included** (`docx` via mammoth, `xlsx` via SheetJS); audio/image/video catalogued only. |
| Q9 | pnpm + Node LTS (`.nvmrc` + `engines`); pnpm workspaces ready. |
| Q10 | First admin promoted manually in Supabase Studio; no seeding code. |
| WS | **Default Web Search** added as an independent MCP server (`mcp-servers/web-search/`): SearXNG (`format=json`) + Playwright/Readability/Turndown scrape; two tools `search_web` / `fetch_page_content`; operational state (`fetch_cache`, `search_audit`) in a dedicated `websearch` schema in the central DB (no own container); auto-registered in `public.tools` + granted to admins; graceful offline via injected status; SSRF-hardened fetch. Local file search stays the priority. Never hardcoded into the Host/AI SDK. |
