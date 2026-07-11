# Getting Started

This guide takes a fresh clone of Project Jarvis to a running, logged-in chat. It covers the two
tiers you need to boot — the **Supabase stack** (Docker) and the **Next.js Host app** — plus creating
your first user (there is no public sign-up by design).

> Everything except LLM inference runs locally. You only need an **OpenRouter API key** for the model.

---

## 1. Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Docker Desktop | current | Runs the Supabase stack. Must be running before `docker compose`. |
| Node.js | **24.15.0** | Pinned in [.nvmrc](jarvis-app/.nvmrc). Use `nvm use` in `jarvis-app`. |
| pnpm | **11.11.0** | Enable with `corepack enable` (ships with Node). |
| `openssl` | any | For generating secrets (bundled with Git for Windows). |
| An authenticator app | — | Google Authenticator, Authy, 1Password, etc. MFA is mandatory. |
| OpenRouter account | — | Provides the `OPENROUTER_API_KEY`. |

---

## 2. Start the Supabase stack

The stack lives in [supabase/](supabase). Its `.env` is **git-ignored**, so a fresh clone has none —
you generate one from the template.

### 2.1 Create `supabase/.env`

```powershell
cd supabase
Copy-Item .env.example .env
```

### 2.2 Generate secrets

Fill these into `supabase/.env`:

```powershell
# Strong random secrets
openssl rand -base64 48   # -> POSTGRES_PASSWORD
openssl rand -base64 48   # -> JWT_SECRET   (used to sign the API keys below)
openssl rand -base64 48   # -> SECRET_KEY_BASE
openssl rand -hex 8       # -> REALTIME_DB_ENC_KEY  (must be 16 chars)
openssl rand -hex 24      # -> WEB_SEARCH_DB_PASSWORD  (the web-search server's own DB)
```

Then mint the **`ANON_KEY`** and **`SERVICE_ROLE_KEY`** — HS256 JWTs signed with the `JWT_SECRET` you
just set. Run this from the `supabase` folder after `JWT_SECRET` is in `.env`:

```powershell
$env:JWT_SECRET = (Select-String -Path .env -Pattern '^JWT_SECRET=(.+)$').Matches[0].Groups[1].Value
node -e "const c=require('crypto'),s=process.env.JWT_SECRET,u=x=>Buffer.from(x).toString('base64url'),sign=r=>{const h=u(JSON.stringify({alg:'HS256',typ:'JWT'})),i=Math.floor(Date.now()/1e3),p=u(JSON.stringify({role:r,iss:'supabase',iat:i,exp:i+315360000})),d=h+'.'+p;return d+'.'+c.createHmac('sha256',s).update(d).digest('base64url')};console.log('ANON_KEY='+sign('anon'));console.log('SERVICE_ROLE_KEY='+sign('service_role'))"
```

Copy the two printed lines into `supabase/.env` (replacing the placeholders). Also set a
`DASHBOARD_PASSWORD` for Studio.

### 2.3 Configure SearXNG (private web search)

Jarvis funnels all web egress through a self-hosted **SearXNG** container. Its `settings.yml` is
**git-ignored** (it holds a secret), so create one from the template and generate a `secret_key`:

```powershell
Copy-Item .\searxng\settings.yml.example .\searxng\settings.yml
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # -> server.secret_key
```

Paste the printed value into `server.secret_key` in `supabase/searxng/settings.yml`. JSON output is
already enabled (`search.formats: [html, json]`). SearXNG is bound to **loopback only**
(`127.0.0.1:8080`) — it is never exposed on your network.

### 2.4 Boot

```powershell
docker compose up -d --wait
```

All containers (`jarvis-db`, `jarvis-auth`, `jarvis-rest`, `jarvis-realtime`, `jarvis-storage`,
`jarvis-kong`, `jarvis-studio`, `jarvis-searxng`, `jarvis-web-search-db`, `jarvis-mcp-websearch`, …)
should report healthy. The database init scripts in [supabase/db/](supabase/db) run automatically
on first boot.

> The **Web Search MCP server** (`jarvis-mcp-websearch`) and its **own Postgres**
> (`jarvis-web-search-db`) are part of this same stack. That DB is separate from the central Jarvis
> DB and holds only operational state (`fetch_cache`, `search_audit`); its migration
> ([mcp-servers/web-search/migrations/0001_state.sql](mcp-servers/web-search/migrations/0001_state.sql))
> is applied **automatically** on first boot (no manual step). The first `mcp-websearch` boot builds a
> Playwright image and may take a few minutes.

### 2.5 Apply the migrations

The schema/RLS/trigger migrations are **not** auto-run — apply them once against the running DB:

```powershell
Get-ChildItem .\migrations\*.sql | Sort-Object Name | ForEach-Object {
  Get-Content $_.FullName -Raw | docker exec -i jarvis-db psql -v ON_ERROR_STOP=1 -U postgres -d postgres
}
```

This creates `public.users`, `public.tools`, `public.user_tool_access`, enables Row Level Security,
and installs the identity-sync triggers.

### Ports

| Service | URL |
|---|---|
| Kong API gateway | http://localhost:54321 |
| Postgres | `localhost:54322` (db `postgres`, user `postgres`) |
| Studio (DB GUI) | http://localhost:54323 |
| SearXNG (private search) | http://localhost:8080 (loopback only) |
| Web Search MCP server | http://localhost:3010/mcp (loopback only) |

> The web-search server's Postgres (`jarvis-web-search-db`) has **no host port** — it is reachable
> only inside the compose network. Inspect it with `docker exec -it jarvis-web-search-db psql -U
> websearch -d websearch`.

---

## 3. Start the Host app

The app lives in [jarvis-app/](jarvis-app). Its `.env.local` is **git-ignored**.

### 3.1 Create `jarvis-app/.env.local`

```powershell
cd ..\jarvis-app
Copy-Item .env.example .env.local
```

Fill in:

- `NEXT_PUBLIC_SUPABASE_URL` = `http://localhost:54321`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` = the `ANON_KEY` from `supabase/.env`
- `SUPABASE_SERVICE_ROLE_KEY` = the `SERVICE_ROLE_KEY` from `supabase/.env` (server-only — never exposed to the browser)
- `OPENROUTER_API_KEY` = your OpenRouter key

The AI model variables come pre-filled with working, ZDR-capable defaults
(`qwen/qwen3-235b-a22b-thinking-2507`); see the comments in `.env.example` if you want to change them.

### 3.2 Install and run

```powershell
corepack enable
pnpm install
pnpm dev
```

The app is now at **http://localhost:3000**.

---

## 4. Create your first user

There is **no public sign-up** — every account is provisioned by an admin. Create the first user via
the GoTrue admin API using the service-role key. Run from `jarvis-app`:

```powershell
$svc = (Select-String -Path ..\supabase\.env -Pattern '^SERVICE_ROLE_KEY=(.+)$').Matches[0].Groups[1].Value
$body = '{"email":"admin@jarvis.local","password":"ChangeMe!2026","email_confirm":true}'
Invoke-RestMethod -Method Post -Uri 'http://localhost:54321/auth/v1/admin/users' `
  -Headers @{ apikey = $svc; Authorization = "Bearer $svc"; 'Content-Type' = 'application/json' } `
  -Body $body
```

| Field | Default used above |
|---|---|
| Email | `admin@jarvis.local` |
| Password | `ChangeMe!2026` — **change this** |

> These are **not** seeded in the repo; they only exist after you run the command above. Pick your own
> email/password.

---

## 5. Sign in (first-run MFA enrollment)

1. Open http://localhost:3000 → you're redirected to **`/login`**.
2. Enter the email/password you just created.
3. Because you have no MFA factor yet, the app redirects you to **`/mfa/enroll`**. Do **not** browse
   there directly — it needs an active (aal1) session first.
4. Scan the QR code with your authenticator app (or type the shown secret manually).
5. Enter the 6-digit code → you're stepped up to **aal2** and land on **`/chat`**.
6. On later logins you'll go to **`/mfa`** (code challenge only), not enroll.

You can now chat with Jarvis. History is **session-only** (kept in `sessionStorage`, wiped when the tab
closes); **New Chat** clears it immediately. Hover a message for **Copy**; hover your most recent
prompt for **Copy** + **Edit**.

---

## 6. (Optional) Promote yourself to admin

Your `public.users` row exists but has no tool grants. To become an admin (needed for tool access in
later checkpoints), run in Studio's SQL Editor (http://localhost:54323) or via psql:

```sql
update public.users set role = 'admin' where email = 'admin@jarvis.local';
```

The `on_user_role_admin` trigger grants all active tools automatically on promotion.

---

## 7. Run the tests

Backend flows ship with executable tests. With the stack up, run these from the **repo root**:

```powershell
pnpm install                    # installs the root test harness deps
pnpm run test:auth              # Supabase auth + mandatory MFA flow (tests/auth-flow.test.mjs)
pnpm run test:mcp               # MCP client infrastructure unit tests (tests/mcp-infra.test.mjs)
```

The Web Search MCP server also has an end-to-end connection test. Install its deps once, then run it
against the running container:

```powershell
pnpm --dir mcp-servers/web-search install
node mcp-servers/web-search/test/mcp-connection.test.mjs
```

All three suites should print `ALL … ASSERTIONS PASSED`.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `docker compose up` bails / a container keeps restarting | An init script error aborts DB init. Run `docker compose down -v` (wipes the volume) and `up -d --wait` again after fixing `.env`. |
| Chat streams `start` then a friendly error | Usually a bad/empty `OPENROUTER_API_KEY` or an unavailable model. Check the `pnpm dev` terminal for the real `[api/chat]` error. |
| `403 Forbidden` on `/auth/v1/factors` | You opened `/mfa/enroll` without signing in first. Log in at `/login` — the app routes you to enrollment automatically. |
| Env changes don't take effect | Next.js reads `.env.local` only at startup. Restart `pnpm dev`. |
| Stale `adapterFn is not a function` after dependency changes | Stop `pnpm dev`, delete `jarvis-app/.next`, restart. |

---

## How to view / manage the database

- **Studio (GUI):** http://localhost:54323 → *Authentication* (users) or *Table Editor* / *SQL Editor*.
- **psql:**
  ```powershell
  docker exec -it jarvis-db psql -U postgres -d postgres
  ```
