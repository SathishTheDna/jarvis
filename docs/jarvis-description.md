```markdown
# Project Jarvis: Sovereign AI Technical Specification (v1)

## 1. Project Vision & Identity
**Jarvis** is a sovereign, local-first AI assistant designed for both personal use and enterprise deployment. The project’s primary mission is to provide high-performance reasoning over local datasets while maintaining absolute data sovereignty. 

*   **Sovereignty Mandate:** All authentication credentials, relational metadata, file storage, and vector embeddings remain 100% local within the user’s or enterprise’s hardware/Docker environment [365, Conversation History].
*   **Decoupled Reasoning:** Only AI inference (the "brain") is permitted to utilize cloud services (via the Vercel AI SDK), ensuring the assistant remains model-agnostic and portable [Conversation History].

---

## 2. Core Architecture (The MCP Roles)
Jarvis adheres to the **Model Context Protocol (MCP)** 4-role model to ensure modularity and interoperability.

1.  **MCP Host (Next.js App):** The primary user interface. It manages the chat session, authenticates users, and orchestrates tool calls between the LLM and the local servers [339, 435, Conversation History].
2.  **MCP Client:** A protocol handler embedded in the Host that performs the "initialization handshake," discovers server capabilities, and validates JSON-RPC 2.0 requests against strict schemas.
3.  **MCP Servers (The Data Workers):** Independent Node.js/Python instances running in Docker. Each server is responsible for one specific "Root Folder" of data and exposes it to the client via the standard protocol [339, 436, Conversation History].
4.  **LLM (The Reasoning Engine):** Accessed via the Vercel AI SDK. Jarvis defaults to **Google Gemini 3 Flash Preview** via **OpenRouter** (chat and embeddings both routed through OpenRouter), allowing for "constant code" regardless of the underlying inference service [363, Conversation History].

> **Default Web Search server:** Jarvis ships one built-in MCP server beyond the file/knowledge
> workers — a **Web Search** server (SearXNG-backed) that lets Jarvis search the public internet
> out-of-the-box. It is an **independent MCP server** (never hardcoded into the Host/AI SDK) with its
> own database, and local file search remains the priority. See §9.

---

## 3. The Local Backend Stack
The backend is a unified, self-hosted **Supabase** instance running in **Docker Compose**.

*   **Identity (GoTrue):** Handles local authentication and mandatory **Multi-Factor Authentication (MFA/TOTP)**. Credentials never leave the local environment [16, 270, 306, Conversation History].
*   **Database (PostgreSQL 17+):** The relational engine for metadata and application state.
*   **Vector Engine (pgvector):** Provides integrated semantic search using **HNSW (Hierarchical Navigable Small World)** indexes. Document vectors are **not** stored centrally — each MCP server runs its own dedicated pgvector container (see §4.4). Each pgvector node supports up to ~50 million vectors with sub-10ms query latency before requiring horizontal sharding [18, 343, 348, Conversation History].
*   **File Access (Windows Explorer + Web UI):** Each file/knowledge MCP server maps its **Root Folder** to a host **bind-mount** named `files/`, so the corpus is browsable natively in **Windows Explorer** and any local tool. Each server also bundles a lightweight **web file-explorer** (upload, manage, and mp3/mp4 playback in the browser) exposed on its own port. **Supabase Studio** remains the central admin GUI for identity/registry/RBAC — it is not the corpus browser [Conversation History].
*   **Private Web Search (SearXNG):** A self-hosted, zero-cost metasearch engine runs as an internal Docker service (`format=json`). It is **not** exposed publicly and is consumed only by the Web Search MCP server (§9), keeping all web egress under local control.

---

## 4. Comprehensive Database Schema (SQL)

### 4.1. Table: `public.users`
Stores Jarvis-specific identity records [17, Conversation History].
```sql
CREATE TABLE public.users (
  id uuid REFERENCES auth.users NOT NULL PRIMARY KEY,
  email text UNIQUE NOT NULL,
  role text DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  mfa_enabled boolean DEFAULT true, -- Enforced at the app layer
  created_at timestamptz DEFAULT now()
);
```

### 4.2. Table: `public.tools` (The MCP Registry)
Tracks active MCP servers and their physical root directories [Conversation History].
```sql
CREATE TABLE public.tools (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  name text NOT NULL, -- e.g., "Engineering Docs"
  endpoint_url text NOT NULL, -- Internal Docker URL (e.g., http://mcp-eng:3001)
  root_folder_path text NOT NULL, -- Path on the host system
  is_active boolean DEFAULT true,
  description text
);
```

### 4.3. Table: `public.user_tool_access` (Admin Toggle Logic)
The junction table for tool-level **Role-Based Access Control (RBAC)** [82, Conversation History].
```sql
CREATE TABLE public.user_tool_access (
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  tool_id uuid REFERENCES public.tools(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, tool_id)
);
```

### 4.4. Table: `documents` (Per-Server Vector Store)
Stores text chunks for one MCP data source. **This table does NOT live in the central Jarvis
database.** Each MCP server owns its own dedicated Postgres/pgvector container, and this table lives
inside that server's database. Because one server = one bucket, no `tool_id` column is needed (the
whole database *is* the bucket). The Host never queries this table directly — it retrieves only
through the server's `search` MCP tool.
```sql
-- Lives in each MCP server's OWN Postgres/pgvector container, not the central DB.
CREATE TABLE documents (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  content text NOT NULL,
  metadata jsonb, -- { "filename": "spec.pdf", "subfolder": "project_a/docs", "mime": ..., "kind": "text" | "media" }
  embedding vector(3072) -- text-embedding-3-large (via OpenRouter); media rows embed a metadata descriptor
);

-- HNSW Index for high-speed retrieval
CREATE INDEX ON documents USING hnsw (embedding vector_cosine_ops);
```

---

## 5. Data Ingestion & Sovereignty Logic

### 5.1. The "One Server = One Folder" Pattern
Each MCP server monitors exactly one **Root Folder** recursively. This simplifies permissioning by grouping data into "Project Buckets" [Conversation History].
*   **Watcher Callbacks:** Servers use local filesystem watchers (e.g., `chokidar`) to trigger ingestion immediately when a file is created, updated, or deleted [52, Conversation History].
*   **Direct Sync:** Adding a file to the Root Folder — via **Windows Explorer** (it is a host bind-mount) or the server's bundled **web file-explorer** — automatically triggers the ingestion loop.

### 5.2. Ingestion Workflow
1.  **Detection:** Local watcher detects a change in `/data/project_alpha/specs.md`.
2.  **Processing:** The server reads the file and performs semantic chunking (512 tokens).
3.  **Vectorization:** Embeddings are generated via the Vercel AI SDK (OpenAI `text-embedding-3-large`, 3072 dims, routed through OpenRouter).
4.  **Upsert:** The chunks are stored in the MCP server's own `documents` table (in that server's dedicated pgvector container) [Conversation History].

### 5.3. Media Files (Metadata-Only Cataloguing)
Non-text media (image, audio, video) is **never decoded, interpreted, or embedded from its bytes**.
Instead the server writes a single **metadata-only** record per media file — filename, subfolder,
MIME type, size — and embeds a short **text descriptor** of that metadata so the file is findable by
semantic search. When a query matches, Jarvis surfaces a **pointer** (e.g. *"There is a relevant
audio file `briefing.mp3` in the knowledge folder — open it in the file explorer"*) instead of
fabricating contents. Everything placed under the Root Folder is authorized **corporate knowledge**;
tool-level RBAC (§6) alone governs who may search it.

---

## 6. Access Control & Security
Jarvis implements **Binary RBAC** via an **Admin Dashboard** [Conversation History].

*   **Principle of Least Privilege:** By default, a user has access to **zero** tools. 
*   **Admin Toggles:** An administrator must explicitly toggle a tool "ON" for a user in the `user_tool_access` table [82, Conversation History].
*   **Validation:** Before any LLM request, the Jarvis Host verifies that the user is authorized to call the requested MCP server. If unauthorized, the tool call is blocked at the application layer [451, Conversation History].
*   **Read-Only Integrity:** Primary data sources are configured with **Method Filters** allowing only `read` and `list` operations, ensuring Jarvis cannot delete or modify standard documentation [451, Conversation History].

---

## 7. Scaling and Performance Targets
*   **Threshold:** A single-node Supabase instance is optimized for up to **50 million vectors**.
*   **Latency:** Retrieval targets are **<10ms** for vector similarity searches.
*   **Resources:** The local Docker host requires a minimum of **4GB RAM** to support the full Supabase stack and background ingestion workers [392, Conversation History].

---

## 8. Deployment & Portability
Jarvis uses a unified `.env` structure to allow instant switching between local dev environments and production servers [Conversation History].

```bash
# SUPABASE CONNECTION
SUPABASE_URL=http://localhost:54321
SUPABASE_ANON_KEY=your-local-key

# AI ORCHESTRATION (chat + embeddings both via OpenRouter through the Vercel AI SDK)
OPENROUTER_API_KEY=your-cloud-api-key
CHAT_MODEL_ID=google/gemini-3-flash-preview
CHAT_MODEL_CONTEXT_LENGTH=1048576    # gemini-3-flash-preview 1M-token context window
CHAT_MODEL_MAX_OUTPUT_TOKENS=65536   # reserved for the reply / generation cap
EMBEDDING_MODEL_ID=openai/text-embedding-3-large
EMBEDDING_MODEL_MAX_INPUT_TOKENS=8191  # max tokens per embed request (chunking bound)
EMBEDDING_MODEL_DIMENSIONS=3072        # output vector size; must match pgvector vector(N)

# MCP REGISTRY (runtime source is public.tools; this is bootstrap seed only)
MCP_SERVERS=[{"name":"web-search", "url":"http://mcp-websearch:3010/mcp"}]

# PRIVATE WEB SEARCH (internal Docker service; consumed only by the web-search MCP server)
SEARXNG_URL=http://searxng:8080
```

---

## 9. Default Web Search Capability (Online, Sovereign)

Jarvis includes a **default web-search capability** so it can answer questions about current or
external information out-of-the-box. It is implemented strictly as an **independent MCP server**
(`mcp-servers/web-search/`) — never hardcoded into the Vercel AI SDK or the Next.js Host — to
preserve the MCP boundary and the Sovereignty Mandate.

### 9.1 Priority
Local file/knowledge search is the **priority**. The Host system prompt directs Jarvis to prefer
authorized local knowledge tools and to fall back to web search only when local data is insufficient
or the query concerns current/external information.

### 9.2 Engine — SearXNG (private, zero-cost)
A self-hosted **SearXNG** container provides aggregated search results with `format=json` enabled for
easy parsing. It runs on the internal Docker network only; all web egress is funneled through it.

### 9.3 Two-stage, two-tool design (anti-context-bloat)
| Tool | Input | Output | When the LLM uses it |
|---|---|---|---|
| `search_web` | `{ query, max_results? (1–10, default 5) }` | `[{ title, url, snippet }]` | To discover relevant pages — compact snippets only. |
| `fetch_page_content` | `{ url }` | `{ url, markdown }` (bounded) | To read one chosen page — Playwright renders it, Readability extracts the main content, Turndown converts HTML → clean Markdown. |

The model searches first, then fetches only the specific URL(s) worth reading in full. Result and
markdown sizes are capped for token efficiency. The `fetch_page_content` scraper is SSRF-hardened
(only `http`/`https`; private/loopback/link-local/metadata IP ranges blocked).

### 9.4 Operational state (central `websearch` schema)
Because its data is the live public internet, this server does **not** get its own Postgres container.
It keeps only lightweight operational state — an optional page cache (`fetch_cache`) and a
`search_audit` log, not a vector corpus — in a dedicated **`websearch` schema inside the central
Jarvis DB**. See [supabase-description.md](supabase-description.md) §6.

### 9.5 Registration & default access
A migration auto-registers the server in `public.tools`; a trigger/bootstrap grants it to every
`admin` in `user_tool_access`, so web search is **available immediately** after the first admin is
promoted. Non-admins retain the zero-tool default (least privilege).

### 9.6 Graceful offline
If SearXNG or the web-search server is unreachable, the Host's MCP handshake catches the failure and
injects a controlled status (e.g. *"The web search tool is currently offline"*) into the LLM context
instead of crashing or exposing raw network errors.