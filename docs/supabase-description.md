# Supabase Architecture — Project Jarvis

> **Scope:** This document is the authoritative description of the **Supabase / database tier** for
> Project Jarvis. It complements the master spec [jarvis-description.md](jarvis-description.md) and
> the Host plan [jarvis-app-description.md](jarvis-app-description.md). Where the master spec and this
> file disagree, the master spec wins; raise a note in
> [temp-claude-questions-and-answers.md](temp-claude-questions-and-answers.md).
>
> **Status:** Design / planning — implementation happens checkpoint-by-checkpoint in
> [implementation-steps.md](implementation-steps.md).

---

## 1. Two-Tier Database Topology (Sovereignty + Isolation)

Jarvis deliberately splits persistence into **two independent tiers**, both 100% local (Docker):

```mermaid
flowchart TB
    subgraph Central["Central Supabase Stack  (identity + registry + RBAC)"]
        GT[GoTrue / Auth]
        PG[(Postgres 17 + pgvector)]
        ST[Storage]
        STU[Studio]
        KONG[Kong API Gateway]
        RT[Realtime]
    end

    subgraph PerServer["Per-MCP-Server Databases  (Q4 = A: one container each)"]
        DB1[(mcp-eng db\npgvector)]
        DB2[(web-search db\npgvector/state)]
        DBn[(...other servers)]
    end

    HOST[Next.js MCP Host] -->|auth, RBAC, registry| Central
    HOST -->|MCP tools only| MCP1[Eng MCP Server] --> DB1
    HOST -->|MCP tools only| MCPW[Web-Search MCP Server] --> DB2
    MCPW --> SEARX[SearXNG]
```

| Tier | What it stores | Who owns it | Who may query it |
|---|---|---|---|
| **Central Supabase stack** (`supabase/`) | Identity (`auth.users`), `public.users`, `public.tools` registry, `public.user_tool_access` RBAC | The Host | The Host (server-side), via anon + service-role clients |
| **Per-server DB** (one per MCP server) | That server's own `documents` vectors and/or state (e.g. web-search cache) | The individual MCP server | **Only** that MCP server — never the Host directly |

**Hard rule:** the Host **never** connects to a per-server database. It reaches server data only
through that server's MCP tools (e.g. `search`, `search_web`). This is the Q3 = A / Q4 = A decision
and the backbone of the sovereignty + least-privilege model.

---

## 2. The Central Supabase Stack

Self-hosted **full** Supabase bundle via Docker Compose (Q7), targeting Windows + Docker Desktop
(WSL2, 8 GB allocated in `.wslconfig`).

| Service | Image (indicative) | Role in Jarvis |
|---|---|---|
| **Postgres 17 + pgvector** | `supabase/postgres` | Relational engine for identity/registry/RBAC. pgvector installed but the central DB holds **no** document vectors. |
| **GoTrue** | `supabase/gotrue` | Email/password auth + **mandatory TOTP MFA** (`aal2`). Short access-token TTL + refresh rotation. |
| **Storage API** | `supabase/storage-api` | Part of the Supabase bundle (object storage). **Not** the corpus browser — knowledge files live on each MCP server's host bind-mount (`files/`). |
| **Studio** | `supabase/studio` | Central admin GUI: inspect tables, **manually promote the first admin**. Knowledge corpora are browsed via each server's **web file-explorer** + **Windows Explorer**. |
| **Kong** | `kong` | API gateway; single public entry (`http://localhost:54321`). |
| **Realtime** | `supabase/realtime` | Change streams (available; optional for Phase 1). |
| **Meta / pooler** | `supabase/postgres-meta`, `supavisor` | Schema introspection + connection pooling. |

### 2.1 Networking

- All services share a private Docker network. The only host-exposed port is Kong (`54321`) and, for
  local dev convenience, Studio.
- The MCP servers and SearXNG live on the **same** Docker network so the Host can reach them by
  service name (e.g. `http://mcp-websearch:3010`, `http://searxng:8080`) without exposing them
  publicly.

---

## 3. Central Schema (SQL)

The central DB holds exactly three application tables (plus GoTrue's `auth.*`). Full DDL lives in
`supabase/migrations/`. Summary (authoritative DDL in master spec §4.1–4.3):

### 3.1 `public.users`
Mirror of `auth.users` with Jarvis role + MFA flag.
```sql
CREATE TABLE public.users (
  id uuid REFERENCES auth.users ON DELETE CASCADE NOT NULL PRIMARY KEY,
  email text UNIQUE NOT NULL,
  name text,                                              -- display name, set once at creation, immutable (0008)
  role text DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  mfa_enabled boolean DEFAULT true,
  requires_password_change boolean NOT NULL DEFAULT true, -- forces /update-password on first sign-in
  created_at timestamptz DEFAULT now()
);
```
The **display name** (`0008_users_name.sql`) is entered by the admin when creating a user and is
**immutable** thereafter: a `BEFORE UPDATE OF name` trigger (`enforce_name_immutable()`) rejects any
change once a non-null name is set. It is shown in the chat/admin header and roster (falling back to
the email when null) and is injected into the chat system prompt so Jarvis addresses the user by name.

### 3.2 `public.tools` — the MCP registry
Every MCP server (including **web-search**) auto-registers here. `description` doubles as the LLM-
facing **data manifest**.
```sql
CREATE TABLE public.tools (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  name text NOT NULL,                 -- e.g. "Web Search", "Engineering Docs"
  endpoint_url text NOT NULL,         -- internal Docker URL, e.g. http://mcp-websearch:3010/mcp
  root_folder_path text NOT NULL,     -- filesystem root, or a sentinel like 'web://searxng'
  is_active boolean DEFAULT true,
  default_access boolean NOT NULL DEFAULT false, -- auto-granted to every user (e.g. Web Search)
  description text                    -- data manifest: when the LLM should use this server
);
```

### 3.3 `public.user_tool_access` — binary RBAC
```sql
CREATE TABLE public.user_tool_access (
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  tool_id uuid REFERENCES public.tools(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, tool_id)
);
```

> **`public.documents` is intentionally NOT in the central DB.** It lives in each MCP server's own
> pgvector container (§5 and master spec §4.4).

---

## 4. Authentication, MFA & Session Security

- **Sign-in:** email + password (GoTrue), producing an `aal1` session.
- **Mandatory TOTP MFA:** a signed-in user with no verified TOTP factor is force-redirected to
  enrollment; no app data is reachable until a factor is verified and the session is stepped up to
  `aal2`.
- **Assurance-level enforcement (defense in depth):**
  - *App layer:* protected routes and `/api/chat` require `aal2` (fail-closed).
  - *DB layer:* a `restrictive` RLS policy requiring `auth.jwt() ->> 'aal' = 'aal2'` on every
    user-facing table, so nothing is readable at `aal1`.
- **Short-lived sessions (Q6):** GoTrue `JWT_EXPIRY = 3600` (1 h) access tokens + **refresh-token
  rotation with reuse detection**. The Host middleware silently refreshes via `getClaims()`.
- **Zero-Email provisioning:** there is **no SMTP relay** and **no transactional email**. GoTrue runs
  with `GOTRUE_MAILER_AUTOCONFIRM=true`, so accounts are confirmed on creation. Admins create users
  and reset passwords out-of-band via the Supabase Admin API (`auth.admin.createUser` /
  `auth.admin.updateUserById` with `email_confirm: true`), each yielding a **one-time temporary
  password** shared over a secure channel. A `public.users.requires_password_change` flag (mirrored
  into JWT `app_metadata`) forces such users to `/update-password` and then through mandatory TOTP
  (`aal2`) before any access.
- **Client rules:** use `@supabase/ssr`; authorize with `getClaims()`, **never** `getSession()`.

### 4.1 Client tiers in the Host
| Client | Key | Location | Purpose |
|---|---|---|---|
| Browser client | anon | client | UI reads bound by RLS |
| Server client | anon | per-request (cookie-bound) | RSC/route-handler reads as the user |
| Admin client | **service-role** | **server-only** | Privileged writes (registry, RBAC, role changes) |

The service-role key is never bundled to the client and never placed in a `NEXT_PUBLIC_*` variable.

---

## 5. Per-Server Databases (Q4 = A)

Each MCP server runs its **own dedicated Postgres/pgvector container** — the strongest isolation
level. Consequences:

- **Knowledge servers** (e.g. engineering docs) hold a `documents` table (`vector(3072)`, HNSW,
  OpenAI `text-embedding-3-large` via OpenRouter). No `tool_id` column — the whole DB *is* the bucket.
- **The Web-Search server** does NOT get its own database. Its data is the live public internet, so it
  keeps only lightweight **operational state** (optional result/page cache + an audit log), which is
  consolidated into a dedicated **`websearch` schema inside the central Supabase stack** — no separate
  Postgres container. See §6.
- **Teardown:** removing a knowledge server = removing its container + volume, with zero impact on the
  central stack or other servers.
- **Provisioning:** each server folder under `mcp-servers/<name>/` ships its own
  `docker-compose.yml` fragment (or service block) + its own `migrations/`.

---

## 6. Web-Search Server Operational State

The web-search MCP server (`mcp-servers/web-search/`) uses a small set of tables purely for
**operational efficiency and auditability** — not for storing a searchable corpus. To honour the
low-memory constraint there is **no dedicated Postgres container**; these tables live in a dedicated
**`websearch` schema inside the central Jarvis DB** (`jarvis-db`), applied via
`supabase/migrations/0010_web_search_state.sql`:

```sql
-- Lives in the `websearch` schema of the CENTRAL Jarvis DB (no separate container).
CREATE SCHEMA IF NOT EXISTS websearch;

-- Optional: short-lived cache of cleaned page markdown to avoid re-scraping.
CREATE TABLE websearch.fetch_cache (
  url          text PRIMARY KEY,
  markdown     text NOT NULL,
  fetched_at   timestamptz DEFAULT now(),
  expires_at   timestamptz DEFAULT now() + interval '24 hours'
);

-- Optional: audit trail of searches for the enterprise (no PII beyond the query).
CREATE TABLE websearch.search_audit (
  id           uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  query        text NOT NULL,
  result_count int,
  created_at   timestamptz DEFAULT now()
);
```

> The cache is best-effort: a cache miss simply triggers a live SearXNG query / Playwright scrape.
> The server remains fully functional if these tables are empty.

---

## 7. Registration & Default RBAC (Out-of-the-Box Web Search)

Because the first admin is **promoted manually** in Studio (Q10), we cannot seed RBAC before an
admin exists. The bootstrap sequence:

1. **Auto-register the tool.** A migration inserts the web-search server into `public.tools`
   (`name='Web Search'`, `endpoint_url='http://mcp-websearch:3010/mcp'`,
   `root_folder_path='web://searxng'`, plus a data-manifest `description`).
2. **Grant on admin promotion.** A trigger (or the admin-bootstrap script) grants **every** `admin`
   user access to all **default** tools (web-search is flagged default) by inserting into
   `public.user_tool_access`. This makes web search available immediately once the first user is
   promoted to `admin`, with no manual toggling.
3. **Default-on tools for everyone (`0007`).** Web Search is flagged `default_access = true`. Every
   **new** user is auto-granted the active default-access tools by the `handle_new_user` trigger (via
   `grant_default_tools_to_user(uuid)`), and `0007` backfilled all existing users. An admin can still
   revoke a user's Web Search grant in the dashboard; because the grant is only ever issued once (at
   creation / backfill), a revoked user stays revoked — i.e. **enabled by default, unless explicitly
   disabled**.

```sql
-- Idempotent grant of default tools to all admins (run after admin promotion).
INSERT INTO public.user_tool_access (user_id, tool_id)
SELECT u.id, t.id
FROM public.users u
CROSS JOIN public.tools t
WHERE u.role = 'admin'
  AND t.name = 'Web Search'
ON CONFLICT DO NOTHING;
```

Non-admin users are granted the **default-access** tools (currently Web Search) at creation; all
other tools remain opt-in (least privilege) and an admin toggles them per user in the dashboard.

---

## 8. Row Level Security (RLS) Policy Model

| Table | Policy summary |
|---|---|
| `public.users` | `restrictive` `aal2`; a user may `SELECT` only their own row; role changes only via service-role. |
| `public.tools` | `restrictive` `aal2`; readable by authenticated users; writes only via service-role (admin). |
| `public.user_tool_access` | `restrictive` `aal2`; a user may read only their own grants; writes only via service-role (admin). |

All policies are `restrictive` (AND-combined) so the `aal2` requirement can never be bypassed by a
permissive policy. RLS is **enabled** on every table before any policy is written (fail-closed).

---

## 9. Migrations Layout

```text
supabase/
├── docker-compose.yml            # full central stack + searxng + web-search services (see note)
├── .env                          # stack secrets (git-ignored)
├── .env.example                  # committed template
└── migrations/
    ├── 0001_schema.sql           # users, tools, user_tool_access
    ├── 0002_rls.sql              # enable RLS + restrictive aal2 + self/admin policies
    ├── 0003_triggers.sql         # auth.users -> public.users sync; grant-default-tools-to-admins
    └── 0004_seed_web_search.sql  # register web-search in public.tools (idempotent)
```

> **Compose note:** the central stack, SearXNG, and each MCP server may live in one root compose file
> or be split into per-service files combined with `docker compose -f`. The plan
> ([implementation-steps.md](implementation-steps.md)) uses a root compose that includes the central
> Supabase stack + `searxng` + `mcp-websearch` + the web-search server's own `postgres` container.

---

## 10. Environment Variables (central stack)

`supabase/.env` (git-ignored; `.env.example` committed without secrets):

```bash
POSTGRES_PASSWORD=...
JWT_SECRET=...                 # >= 32 chars
ANON_KEY=...                   # signed with JWT_SECRET
SERVICE_ROLE_KEY=...           # signed with JWT_SECRET (server-only)
JWT_EXPIRY=3600                # 1h access tokens (Q6)
GOTRUE_MFA_ENABLED=true
GOTRUE_MFA_TOTP_ENROLL_ENABLED=true
GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED=true
GOTRUE_SECURITY_REFRESH_TOKEN_REUSE_INTERVAL=10
SITE_URL=http://localhost:3000
```

The Host consumes `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and
`SUPABASE_SERVICE_ROLE_KEY` (server-only) from `jarvis-app/.env.local`.

---

## 11. Backups, Sovereignty & Operations

- **Sovereignty:** all identity, metadata, vectors, files, and search state stay on local hardware.
  Only LLM inference and embeddings leave the machine (via OpenRouter/Vercel AI SDK), per the
  decoupled-reasoning rule. Web search egress goes only through the local **SearXNG** instance.
- **Backups:** `pg_dump` of the central DB + each per-server DB on a schedule; volumes excluded from
  git (`.gitignore`).
- **Resource footprint:** full stack + SearXNG + per-server DBs comfortably fit the 8 GB WSL2
  allocation; scale pgvector nodes independently if a knowledge server grows toward ~50M vectors.
- **Failure posture:** the Host treats every DB/tool as fallible. DB/auth errors fail **closed**
  (deny); MCP-server/SearXNG outages fail **soft** (a controlled "tool offline" status is injected
  into the LLM context — see [jarvis-app-description.md](jarvis-app-description.md) §12).
