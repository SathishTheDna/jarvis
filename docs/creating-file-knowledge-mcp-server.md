# Creating a Knowledge Base (folder-as-a-corpus)

**Audience:** an administrator operating a running Project Jarvis environment.
**Goal:** add a new private knowledge base (KB) that Jarvis can search — for
example a **Sales** KB of proposals, price lists and battlecards — grant it to
the right people, and understand the security model behind it.

> **Running example.** Throughout this guide we add a KB called **Sales**.
> Substitute your own name wherever you see *Sales*.

---

## 1. The model in one paragraph

There is exactly **one** file-knowledge MCP server. It watches a single Root
Folder and treats **each top-level subfolder as one independent "corpus"** (a
knowledge base). Creating a KB is therefore not a deployment task and not a
code-writing task — it is simply **making a folder**:

```text
mcp-servers/file-knowledge/files/
├── Sales/            ← one corpus  ("Sales" KB)
│   ├── pricing.md
│   └── proposals/acme.docx
└── Engineering/      ← another corpus ("Engineering" KB)
    └── architecture.md
```

Files dropped into a corpus folder are ingested automatically (chunked,
embedded, stored). The Host then mirrors each folder into its tool registry, an
admin grants it to users, and Jarvis can search it. Files placed at the **root**
of `files/` (not inside a corpus folder) are ignored.

```mermaid
flowchart LR
  subgraph host["Host machine"]
    A["Admin runs:\nmkdir files/Sales\n+ drops files in"]
    B["mcp-servers/file-knowledge/files/Sales/"]
    A --> B
  end

  subgraph compose["Jarvis compose network"]
    C["mcp-file-knowledge\n(:3020 /mcp + /healthz + /internal/corpora)"]
    D["jarvis-db · corpora.documents\n(HASH-partitioned, role corpora_worker)"]
    B -. "bind-mount /data/files" .-> C
    C -- "embed + upsert (WHERE corpus='Sales')" --> D
  end

  subgraph app["Jarvis Host (Next.js)"]
    E["Admin → Tools → Sync corpora\n(reconcile → default-OFF tool row)"]
    F["Admin → User → grant 'Sales'"]
    G["Chat + MCP client"]
  end

  C -- "GET /internal/corpora (token)" --> E
  E -- "writes public.tools" --> D
  F -- "writes user_tool_access" --> D
  G -- "search(query) + x-jarvis-corpora" --> C
  C -- "POST /api/internal/embed (token)" --> H["Host embed proxy\n(holds OPENROUTER_API_KEY)"]
```

**At a glance:**

| Step | What | Where |
| ---- | ---- | ----- |
| 1 | Create the corpus folder (`mkdir files/<Name>`) | host filesystem (terminal) |
| 2 | Drop files in — they auto-ingest | host filesystem |
| 3 | **Sync corpora** to register the folder | Admin → Tools |
| 4 | Grant the KB to specific users | Admin → Users → *user* |
| 5 | Ask Jarvis a question | Chat |

---

## 2. Prerequisites

- The Jarvis stack is running (`docker compose -f supabase/docker-compose.yml up -d`)
  and the Host app is running (`pnpm -C jarvis-app dev` in dev).
- The file-knowledge container is healthy:
  `(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3020/healthz).Content` → `{"status":"ok"}`.
- The Host holds `OPENROUTER_API_KEY` (embeddings flow through it — the MCP
  container has no key of its own; see §6).
- You are signed in as an **admin** (role `admin`, MFA `aal2`).

---

## 3. Step 1 — Create the corpus folder

KB creation is **terminal-only by design** — there is deliberately no upload,
file-write, or mkdir API anywhere in the system (see §6). From the repo root:

```powershell
New-Item -ItemType Directory -Force -Path mcp-servers/file-knowledge/files/Sales
```

The corpus **name is the folder name** (`Sales`). Choose it carefully: renaming
the folder later is a **destructive re-key** — the old corpus disappears and a
brand-new, empty one appears under the new name (all grants must be re-issued).

The `files/` tree is git-ignored (private knowledge) except for a `.gitkeep`, so
your corpus contents never land in version control.

---

## 4. Step 2 — Add files (automatic ingestion)

Drop documents into `files/Sales/` (subfolders are fine — they are recorded as
`subPath` metadata but still belong to the `Sales` corpus). Supported text types
(`.txt/.md/.csv/.json/.log/.tsv`, `.docx`, `.xlsx/.xls/.xlsm`) are extracted,
chunked (512 tokens / 50 overlap), embedded, and stored. Image/audio/video files
are catalogued as **metadata-only** searchable records (no byte embedding).

The watcher polls the bind-mount (Docker Desktop bind-mounts do not deliver
inotify events), so ingestion starts within a couple of seconds. Confirm it:

```powershell
docker logs jarvis-mcp-file-knowledge --tail 5
#  → [ingest] Sales/pricing.md: 3 chunk(s) embedded
```

Editing a file re-ingests it (old chunks replaced in one transaction); deleting a
file removes its rows. Unchanged files are skipped on restart (content hash).

---

## 5. Step 3 & 4 — Register and grant

1. Go to **Admin → Tools** and click **Sync corpora**. The Host calls the
   server's read-only `GET /internal/corpora`, sees the `Sales` folder, and
   inserts a new registry row (`public.tools`) for it. New corpora are created
   **default-OFF and opt-in**: the row is inactive/ungranted until you act, so a
   new folder can never silently expose data (fail-closed). Corpora whose folders
   have disappeared are deactivated automatically.
2. Activate the tool (if your registry shows an active toggle) and open
   **Admin → Users → *the user*.** Grant **Sales** in the per-user tool matrix.
   Access is binary RBAC via `user_tool_access`; grants take effect on the user's
   next chat request (no restart).

That's it — the user can now ask Jarvis questions answered from the Sales KB.

---

## 6. Security model (why it is built this way)

- **One tool, out-of-band scoping.** The LLM only ever sees a single `search`
  tool. It cannot name, choose, or widen corpora. For each request the Host looks
  up the caller's granted corpora from `user_tool_access` and injects them in the
  `x-jarvis-corpora` header (base64 JSON); the server runs `WHERE corpus = ANY($1)`.
  No grant ⇒ the file-knowledge endpoint is not even connected (no `search` tool).
- **Fail-closed.** Missing/empty header, unknown corpus, or an ungranted corpus
  all return an empty result set — never data.
- **Terminal-only KB creation.** There is no upload/file-write/mkdir endpoint.
  KB folders are created out-of-band on the host filesystem, so the web surface
  has no way to write files or create corpora. `GET /internal/corpora` is
  read-only and token-gated (`x-internal-token` = `INTERNAL_API_TOKEN`).
- **Least privilege storage.** All corpora live in `corpora.documents` in the
  central `jarvis-db`, HASH-partitioned on `corpus` (16 partitions), reached as
  the dedicated `corpora_worker` role — scoped to that table alone, no DDL.
- **Zero container egress.** The MCP container holds **no** OpenRouter key and
  has no code path to any external provider. Every embedding (ingest-time and
  query-time) is POSTed to the Host's token-gated proxy
  (`POST /api/internal/embed`), which alone holds `OPENROUTER_API_KEY`. In a
  containerized-Host deployment, attach the MCP server and the Host to the
  `internal: true` `fk-internal` network so there is **zero network egress** as
  well (see `supabase/docker-compose.yml`).
- **Parameterized SQL only**; the vector literal is built solely from
  length-validated numeric embeddings; generic error messages (no stack leaks).

---

## 7. Verify end-to-end

```powershell
# Rows landed for the corpus:
docker exec jarvis-db psql -U postgres -d postgres -c "SELECT corpus, count(*) FROM corpora.documents GROUP BY 1;"

# Connection + scoping contract (single tool, fail-closed scoping, token gate, no writes):
$env:INTERNAL_API_TOKEN = (Select-String -Path supabase/.env -Pattern '^INTERNAL_API_TOKEN=(.+)$').Matches[0].Groups[1].Value
node mcp-servers/file-knowledge/test/mcp-connection.test.mjs   # → ALL MCP-CONNECTION ASSERTIONS PASSED
```

Then, in the browser: sign in as a granted user and ask a question whose answer
lives in the KB — Jarvis should cite it. A user **without** the grant asking the
same question gets no KB results.

---

## 8. Removing a KB

Delete the corpus folder (`Remove-Item -Recurse files/Sales`) — the watcher
removes its rows. Then run **Sync corpora** again: the vanished folder's registry
row is deactivated. Revoke any lingering grants from the per-user matrix.
