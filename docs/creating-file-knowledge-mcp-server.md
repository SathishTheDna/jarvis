# Deploying a New File-Knowledge MCP Server

**Audience:** an administrator operating a running Project Jarvis environment.
**Goal:** stand up a *second, independent* file-knowledge server — a **Sales
Knowledge** corpus — alongside the existing one, with its own watched Root
Folder, its own pgvector database, and its own admin-gated `search` tool, without
touching the Host application code.

> **Running example.** Throughout this guide we deploy a server called
> **Sales Knowledge** that watches a folder of sales collateral (proposals,
> price lists, battlecards, call recordings) and lets Jarvis answer questions
> from it. Substitute your own name/paths wherever you see *Sales Knowledge*.

---

## 1. How this fits together

The `mcp-servers/file-knowledge/` server is **fully generic and env-driven** — a
single container image that watches whatever folder you bind-mount into it,
embeds the files into whatever pgvector database you point it at, and serves a
`search` tool over Streamable HTTP. Nothing in the image is hard-coded to a
particular corpus.

That means deploying **Sales Knowledge** is *not* a code-writing task. It is a
**configuration + provisioning** task:

1. reuse the existing file-knowledge **image** (same build context — no code
   copy, no drift), and
2. give it a **new instance** of everything around it: a new corpus folder, a
   new database, new loopback ports, and a new row in the tool registry.

The Host app discovers the new server automatically from the database registry
(`public.tools`) and enforces access with its existing binary RBAC — so **no
Host code changes and no `supabase-types.ts` regeneration** are required.

```mermaid
flowchart LR
  subgraph host["Host machine (Docker + local dev app)"]
    A["Admin drops files\ninto the Sales Root Folder"]
    B["mcp-servers/sales-knowledge/files/"]
    A --> B
  end

  subgraph compose["Jarvis compose network"]
    C["mcp-sales-knowledge\n(:3021 /mcp + /healthz)\nreuses file-knowledge image"]
    D["sales-knowledge-db\n(pgvector: documents)"]
    E["sales-knowledge-files\n(miniserve web explorer :8082)"]
    F["jarvis-db\n(central registry: public.tools)"]
    C -- "embed + upsert" --> D
    B -. "bind-mount /data/files" .-> C
    B -. "bind-mount /data" .-> E
  end

  subgraph app["Jarvis Host (Next.js)"]
    G["Chat + MCP client"]
    H["Admin dashboard\n(activate + grant access)"]
  end

  G -- "reads registry" --> F
  H -- "writes registry + grants" --> F
  G -- "search(query, top_k)" --> C
  C -- "OpenRouter embeddings" --> I["openrouter.ai\ntext-embedding-3-large"]
```

**Deployment order at a glance:**

| Step | What | Where |
| ---- | ---- | ----- |
| 1 | Create the Root Folder for the new corpus | host filesystem |
| 2 | Add secrets + loopback ports | `supabase/.env` (+ `.env.example`) |
| 3 | Add the three services + volume | `supabase/docker-compose.yml` |
| 4 | Bring the containers up | Docker |
| 5 | Register the server in the tool registry | new SQL migration → `jarvis-db` |
| 6 | Grant access to admins/users | Admin dashboard |
| 7 | Load the corpus + verify ingestion | web explorer / logs |
| 8 | Verify end-to-end in chat | Jarvis chat |

---

## 2. Prerequisites

Confirm the base environment is already running before you begin:

- The central stack is up: `docker compose -f supabase/docker-compose.yml ps`
  shows `jarvis-db`, `jarvis-kong`, etc. healthy.
- The **existing** File Knowledge server is healthy (this is your reference
  implementation):
  ```powershell
  (Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3020/healthz).Content
  # -> {"status":"ok"}
  ```
- `OPENROUTER_API_KEY` is set in `supabase/.env`. The new server reuses the
  **same** key for embeddings. Without it the server still serves `/mcp` and
  `/healthz`, but **ingestion is disabled** (nothing gets embedded).
- You have an **admin** account in Jarvis (needed for Step 6). This server type
  is **admin-only by default** — it is not granted to regular users unless an
  admin explicitly toggles it on.

> All new host ports in this guide are bound to **loopback only**
> (`127.0.0.1`). The server is never reachable from the LAN; only the local
> machine and the compose network can talk to it.

---

## 3. Step 1 — Create the Root Folder for the Sales corpus

Each instance must watch its **own** directory so corpora never mix. Create a
dedicated, data-only folder for Sales Knowledge (the server image is reused;
only the *data* is new):

```powershell
New-Item -ItemType Directory -Force mcp-servers\sales-knowledge\files | Out-Null
New-Item -ItemType File -Force mcp-servers\sales-knowledge\files\.gitkeep | Out-Null
```

Keep the corpus out of Git (it is private knowledge), but keep the folder
itself. Add to `mcp-servers/sales-knowledge/.gitignore`:

```gitignore
# Private Sales Knowledge corpus — keep the folder, ignore its contents.
files/*
!files/.gitkeep
```

This same folder is what you'll browse in Windows Explorer **and** in the web
file-explorer added in Step 3.

---

## 4. Step 2 — Add secrets and loopback ports

Append the Sales Knowledge block to **both** `supabase/.env.example` (committed,
no secrets) and `supabase/.env` (git-ignored, real values).

`supabase/.env.example`:

```dotenv
# ---- Sales Knowledge MCP server (Streamable HTTP) — loopback only ----
SALES_KNOWLEDGE_MCP_PORT_HOST=3021
# Sales Knowledge web file-explorer (browse/upload the Root Folder) — loopback only.
SALES_KNOWLEDGE_FILES_PORT_HOST=8082

# ---- Sales Knowledge MCP server's own Postgres + pgvector ----
SALES_KNOWLEDGE_DB_PASSWORD=change-this-sales-knowledge-db-password
```

`supabase/.env` (use a real, strong password):

```dotenv
SALES_KNOWLEDGE_MCP_PORT_HOST=3021
SALES_KNOWLEDGE_FILES_PORT_HOST=8082
SALES_KNOWLEDGE_DB_PASSWORD=<generate-a-strong-password>
```

> **Port rule — read this before picking numbers.**
> The existing File Knowledge instance uses `3020` (MCP) and `8081` (web UI).
> Every new instance needs **unique, unused** host ports. We use `3021` and
> `8082`.
>
> There is one subtlety that dictates the *internal* port too: when the Host app
> runs locally (`pnpm dev` with `MCP_HOST_LOOPBACK=1`), it rewrites the
> registry's compose hostname to `localhost` **but keeps the port unchanged**.
> So the container's **internal** port must equal its **published loopback**
> port, and must not collide with `3020`. That is why this instance listens on
> `3021` *inside* the container as well (see `PORT: "3021"` in the next step) and
> publishes `127.0.0.1:3021:3021`. Keeping internal == published avoids hitting
> the wrong container from local dev.

---

## 5. Step 3 — Add the compose services

Add the following **three services** and **one named volume** to
`supabase/docker-compose.yml`. They mirror the existing `file-knowledge-*`
services exactly, with the names, ports, database, and Root Folder swapped for
Sales Knowledge. Note that `mcp-sales-knowledge` **reuses the existing
`file-knowledge` build context** — same image, new configuration.

```yaml
  # ---------------------------------------------------------------------------
  # Sales Knowledge MCP server — its OWN Postgres + pgvector `documents` corpus.
  # Fully separate from the central Jarvis DB and from the File Knowledge DB.
  # The corpus schema is applied automatically on first boot via initdb (we
  # reuse the File Knowledge migration — the schema is identical).
  # ---------------------------------------------------------------------------
  sales-knowledge-db:
    image: pgvector/pgvector:pg17
    container_name: jarvis-sales-knowledge-db
    restart: unless-stopped
    environment:
      POSTGRES_DB: salesknowledge
      POSTGRES_USER: salesknowledge
      POSTGRES_PASSWORD: ${SALES_KNOWLEDGE_DB_PASSWORD}
    volumes:
      - sales-knowledge-db-data:/var/lib/postgresql/data
      - ../mcp-servers/file-knowledge/migrations/0001_documents.sql:/docker-entrypoint-initdb.d/0001_documents.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U salesknowledge -d salesknowledge"]
      interval: 5s
      timeout: 5s
      retries: 10
      start_period: 10s
    logging:
      driver: json-file
      options:
        max-size: "1m"
        max-file: "1"

  # ---------------------------------------------------------------------------
  # Sales Knowledge MCP server — reuses the generic file-knowledge image, points
  # it at the Sales corpus DB + Root Folder. Listens on 3021 (internal AND
  # published) so the local-dev loopback rewrite resolves correctly. Host port
  # bound to LOOPBACK ONLY.
  # ---------------------------------------------------------------------------
  mcp-sales-knowledge:
    build:
      context: ../mcp-servers/file-knowledge
    container_name: jarvis-mcp-sales-knowledge
    restart: unless-stopped
    init: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    depends_on:
      sales-knowledge-db:
        condition: service_healthy
    ports:
      - "127.0.0.1:${SALES_KNOWLEDGE_MCP_PORT_HOST:-3021}:3021"
    environment:
      PORT: "3021"
      DATABASE_URL: postgres://salesknowledge:${SALES_KNOWLEDGE_DB_PASSWORD}@sales-knowledge-db:5432/salesknowledge
      FILES_ROOT: /data/files
      OPENROUTER_API_KEY: ${OPENROUTER_API_KEY}
      EMBEDDING_MODEL_ID: openai/text-embedding-3-large
      EMBEDDING_DIMENSIONS: "3072"
    volumes:
      - ../mcp-servers/sales-knowledge/files:/data/files
    healthcheck:
      test:
        - "CMD"
        - "node"
        - "-e"
        - "fetch('http://localhost:3021/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
      interval: 10s
      timeout: 5s
      retries: 10
      start_period: 30s
    logging:
      driver: json-file
      options:
        max-size: "1m"
        max-file: "1"

  # ---------------------------------------------------------------------------
  # Web file-explorer for the Sales Knowledge Root Folder — browse/upload the
  # same host directory the MCP server watches. Bound to LOOPBACK ONLY.
  # ---------------------------------------------------------------------------
  sales-knowledge-files:
    image: svenstaro/miniserve:0.29.0
    container_name: jarvis-sales-knowledge-files
    restart: unless-stopped
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    command:
      - /data
      - --title
      - "Jarvis Sales Knowledge"
      - --upload-files
      - /data
      - --mkdir
      - --port
      - "8080"
    ports:
      - "127.0.0.1:${SALES_KNOWLEDGE_FILES_PORT_HOST:-8082}:8080"
    volumes:
      - ../mcp-servers/sales-knowledge/files:/data
    logging:
      driver: json-file
      options:
        max-size: "1m"
        max-file: "1"
```

Then add the new volume under the top-level `volumes:` key (next to the existing
`file-knowledge-db-data`):

```yaml
volumes:
  db-data:
  storage-data:
  file-knowledge-db-data:
  sales-knowledge-db-data:
```

Validate the compose file before bringing anything up:

```powershell
docker compose -f supabase/docker-compose.yml config | Out-Null
```

---

## 6. Step 4 — Bring up the new containers

Build and start **only** the new services (this leaves the rest of the stack
untouched):

```powershell
docker compose -f supabase/docker-compose.yml up -d --build `
  sales-knowledge-db mcp-sales-knowledge sales-knowledge-files
```

Confirm all three are up and the corpus DB applied its schema:

```powershell
docker ps --filter name=sales-knowledge
(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3021/healthz).Content   # {"status":"ok"}
docker exec jarvis-sales-knowledge-db psql -U salesknowledge -d salesknowledge -c "\d documents"
```

At this point the server is running and serving `/mcp`, but Jarvis does not know
it exists yet — that's the next step.

---

## 7. Step 5 — Register the server in the tool registry

The Host discovers MCP servers from the `public.tools` table in the **central**
`jarvis-db`, never from hard-coded config. Add a new, idempotent migration.

Create `supabase/migrations/0010_seed_sales_knowledge.sql`:

```sql
-- 0010_seed_sales_knowledge.sql — Register the Sales Knowledge MCP server in the
-- central registry (§7) and grant it to existing admins. Idempotent; safe to
-- re-run. Admin-only by default: no default_access flag, so regular users get
-- nothing until an admin toggles access on in the dashboard. Admins promoted
-- AFTER this runs are granted automatically by the on_user_role_admin trigger.

-- 1. Register the server. `endpoint_url` is the COMPOSE-INTERNAL address (the
--    Host resolves it on the compose network; local dev rewrites host -> localhost
--    but keeps the port, which is why it must match the published 3021).
--    `description` doubles as the LLM-facing data manifest.
INSERT INTO public.tools (name, endpoint_url, root_folder_path, is_active, description)
SELECT
  'Sales Knowledge',
  'http://mcp-sales-knowledge:3021/mcp',
  'file:///data/files',
  true,
  'Semantic search over the private Sales knowledge corpus (proposals, price '
    || 'lists, battlecards, and call transcripts dropped into the watched Root '
    || 'Folder, ingested to pgvector). Exposes one tool: search(query, top_k) '
    || 'returning the top-k most relevant items as [{content, metadata, score}]. '
    || 'Text/document files return matching chunks; image/audio/video files '
    || 'return a metadata-only pointer ({filename, subfolder, mime, kind: '
    || '"media"}). PREFER this authorized local knowledge over external web '
    || 'search for sales questions.'
WHERE NOT EXISTS (
  SELECT 1 FROM public.tools WHERE name = 'Sales Knowledge'
);

-- 2. Grant the now-active tool to any admins that already exist. Idempotent
--    (ON CONFLICT DO NOTHING inside the function).
SELECT public.grant_default_tools_to_admins();
```

Apply it to the central `jarvis-db` (migrations are **not** auto-run):

```powershell
Get-Content supabase\migrations\0010_seed_sales_knowledge.sql -Raw |
  docker exec -i jarvis-db psql -v ON_ERROR_STOP=1 -U postgres -d postgres
# -> INSERT 0 1  (then the grant runs)
```

> **No app rebuild needed.** This migration is pure data (an `INSERT` plus a
> function call) with no schema (DDL) change, so `jarvis-app/supabase-types.ts`
> does **not** need regeneration and the Host does not need to restart — it
> re-reads the registry on every chat request.

---

## 8. Step 6 — Grant access in the Admin dashboard

Sales Knowledge is **admin-only by default** (unlike Web Search, it has no
`default_access` flag). The Step 5 migration already granted it to existing
admins. To make it usable and to extend it to specific non-admin users:

1. Sign in to Jarvis as an admin and open **Admin → Tools**.
2. Confirm **Sales Knowledge** appears with a **live health pill = Online**
   (the dashboard polls each registered server's `/healthz`). If it shows
   Offline, jump to [Troubleshooting](#11-troubleshooting--verification-reference).
3. Ensure the tool's **Active** toggle is on (the migration seeds
   `is_active = true`).
4. To grant a specific user access, open **Admin → Users → \<user\>** and toggle
   **Sales Knowledge** on in that user's tool matrix.

Access changes take effect **immediately** — the chat route re-authorizes tools
on every request, with no caching.

---

## 9. Step 7 — Load the corpus and verify ingestion

Add files to the Root Folder either way:

- **Windows Explorer:** drop files into `mcp-servers\sales-knowledge\files\`
  (subfolders are supported and recorded in each item's metadata).
- **Web explorer:** browse to <http://127.0.0.1:8082> and upload.

The server watches the folder (polling every ~1s on Docker Desktop, because
host-side changes don't deliver inotify events into the container). After a
short debounce it extracts, chunks, embeds via OpenRouter, and upserts into the
corpus.

Supported for full-text ingestion: `.txt`, `.md`, `.csv`, `.tsv`, `.json`,
`.log`, `.docx`, `.xlsx/.xls/.xlsm`. Image/audio/video files are catalogued as a
**metadata-only** searchable pointer (never byte-embedded). Other binaries (e.g.
`.pdf`) are skipped.

Verify ingestion:

```powershell
# Watch the ingestion log while you drop a file:
docker logs jarvis-mcp-sales-knowledge --tail 20

# Confirm rows landed in the corpus:
docker exec jarvis-sales-knowledge-db psql -U salesknowledge -d salesknowledge -c `
  "SELECT metadata->>'filename' AS fn, metadata->>'subfolder' AS sf, count(*) FROM documents GROUP BY 1,2;"
```

> **No `OPENROUTER_API_KEY`?** The log will warn that ingestion is disabled and
> no rows will appear. Set the key in `supabase/.env`, then
> `docker compose -f supabase/docker-compose.yml up -d mcp-sales-knowledge` and
> re-drop the files.

---

## 10. Step 8 — Verify end-to-end in Jarvis chat

1. Sign in as a user who has been granted **Sales Knowledge**.
2. Ask a question that only the corpus can answer (e.g. *"What's our list price
   for the Enterprise tier?"*).
3. Jarvis should call `Sales Knowledge → search`, cite the matching file, and
   prefer it over web search for sales questions (per the data manifest).
4. A user **without** the grant should get no access to this tool — the Host
   filters the registry per-user (fail-closed), so it never appears in their
   tool surface.

> **Local dev Host (`pnpm dev`).** Make sure `jarvis-app/.env.local` has
> `MCP_HOST_LOOPBACK=1` so the compose hostname resolves to
> `localhost:3021`. A containerized Host on the compose network needs no such
> flag — it resolves `mcp-sales-knowledge` directly.

---

## 11. Troubleshooting & verification reference

| Symptom | Likely cause | Fix |
| ------- | ------------ | --- |
| `/healthz` on 3021 fails | container not up / port typo | `docker ps --filter name=sales-knowledge`; check `ports:` and `PORT` both = 3021 |
| Health pill **Offline** in dashboard, but curl works | local Host can't resolve compose host | set `MCP_HOST_LOOPBACK=1` in `jarvis-app/.env.local` and restart `pnpm dev` |
| Tool doesn't appear in a user's chat | not granted (admin-only by default) | grant it in **Admin → Users → \<user\>** |
| Files dropped but no rows in `documents` | `OPENROUTER_API_KEY` missing, or unsupported type (e.g. `.pdf`) | set the key + recreate the service; convert unsupported docs |
| Changes not detected | inotify not delivered on Docker Desktop | polling is on by default; confirm the bind-mount path is correct |
| `up` fails with port already allocated | port collides with File Knowledge (3020/8081) or another service | pick unused ports; keep internal == published |
| Chat calls hit the **wrong** corpus | internal port ≠ published port, so loopback rewrite mis-routes | ensure `PORT`, the published port, and the registry endpoint port all = 3021 |

**Handy checks:**

```powershell
docker ps --filter name=sales-knowledge
(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3021/healthz).Content
docker exec jarvis-db psql -U postgres -d postgres -c "SELECT name, endpoint_url, is_active FROM public.tools WHERE name='Sales Knowledge';"
```

---

## 12. Rollback / teardown

To remove the Sales Knowledge server cleanly:

```powershell
# 1. Deactivate (hides it from all users immediately) or fully remove the registry row:
docker exec jarvis-db psql -U postgres -d postgres -c `
  "DELETE FROM public.tools WHERE name='Sales Knowledge';"   # cascades user_tool_access grants

# 2. Stop and remove the containers + its corpus DB volume:
docker compose -f supabase/docker-compose.yml rm -sf `
  mcp-sales-knowledge sales-knowledge-db sales-knowledge-files
docker volume rm jarvis-supabase_sales-knowledge-db-data
```

Then revert the `docker-compose.yml`, `.env`, and `.env.example` additions and
delete `supabase/migrations/0010_seed_sales_knowledge.sql`. The corpus files on
the host (`mcp-servers/sales-knowledge/files/`) are left untouched — delete them
manually if desired.

> To *temporarily* disable instead of remove, set the registry row's
> `is_active = false`; the Host stops offering the tool and stops health-pinging
> it, but the container and corpus remain intact.

---

## 13. Reusing this guide for the next corpus

To add a *third* server (e.g. **Engineering Docs**), repeat Steps 1–8 with a
fresh, unique set of values:

| Setting | File Knowledge | Sales Knowledge | Your next one |
| ------- | -------------- | --------------- | ------------- |
| MCP port (internal = published) | 3020 | 3021 | 3022 |
| Web-explorer host port | 8081 | 8082 | 8083 |
| Root Folder | `file-knowledge/files` | `sales-knowledge/files` | `<name>/files` |
| DB / user / db-name | `fileknowledge` | `salesknowledge` | `<name>knowledge` |
| Compose services | `mcp-file-knowledge`, … | `mcp-sales-knowledge`, … | `mcp-<name>`, … |
| Registry name | `File Knowledge` | `Sales Knowledge` | `<Name>` |
| Migration | `0009_…` | `0010_…` | `0011_…` |

Because the server image is generic, every new corpus is a config + registry
change only — the Host, its RBAC, and its tool discovery keep working unchanged.
