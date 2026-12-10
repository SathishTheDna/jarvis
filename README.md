# Project Jarvis

A **self-hosted AI knowledge assistant** for companies. Employees ask questions in a chat, and Jarvis
answers from the company's own documents and the web. Company data stays on its own servers, and IT
manages role-based access from a central dashboard.

> **Status:** Phase 1 working prototype, built solo over a weekend.
>
> **License:** All rights reserved. This repository is public for viewing only (see [License](#license)).

<!-- Screenshot: add a picture of the chat and the admin dashboard here. -->

## Why I built it

Company knowledge is spread across documents, code and notes, and finding an answer often takes
longer than it should. Cloud assistants such as Microsoft 365 Copilot can help, but connecting them
to company data needs an extra paid license for every user, and the data runs on the vendor's cloud
and terms. Jarvis explores the alternative: an AI assistant the company runs and controls itself,
built to grow one connector at a time.

## How it works

- **Next.js MCP Host:** a full-stack Next.js app with streaming chat, built on the
  **Model Context Protocol (MCP)**. Every capability runs as its own MCP server, so adding a new
  knowledge source means adding a server, not changing the app.
- **Provider-agnostic AI:** the **Vercel AI SDK** gives one API for chat and embeddings. The
  prototype uses **OpenRouter** with zero-data-retention routing. The plan is to replace it with an
  inference endpoint the company hosts itself, so no data leaves at all.
- **Self-hosted Supabase:** sign-in with mandatory MFA, PostgreSQL with Row Level Security, and
  **pgvector** for embeddings, all in Docker.
- **MCP servers:**
  - **File Knowledge:** watches connected folders, reads PDF, Word, Excel and PowerPoint files, and
    keeps their embeddings in sync for retrieval-augmented generation (RAG).
  - **Web Search:** self-hosted SearXNG search and page reading.

Built with GitHub Copilot in VS Code. The architecture, security and design decisions are my own, and
each step was tested before moving on.

## Documentation

| Doc | Purpose |
|---|---|
| [getting-started.md](getting-started.md) | **Start here** — clone-to-running setup: servers, env, first user, MFA login, tests. |
| [docs/jarvis-description.md](docs/jarvis-description.md) | Master technical specification (source of truth). |
| [docs/jarvis-app-description.md](docs/jarvis-app-description.md) | MCP Host (Next.js app) implementation plan. |
| [docs/supabase-description.md](docs/supabase-description.md) | Supabase / database tier architecture. |
| [docs/implementation-steps.md](docs/implementation-steps.md) | Checkpoint-by-checkpoint build plan with tests. |
| [docs/temp-claude-questions-and-answers.md](docs/temp-claude-questions-and-answers.md) | Resolved planning-decision log. |

## Getting started

See **[getting-started.md](getting-started.md)** for the full walkthrough: bring up the Docker stack,
apply the database migrations, run the Next.js Host app, create your first user and enroll MFA, and
run the test suites. Everything except LLM inference runs locally; you only need an **OpenRouter API
key** and an **authenticator app** (MFA is mandatory). There is no public sign-up by design.

## Security posture

- **Sovereign / local-first:** identity, metadata, files, and vectors never leave the local Docker
  host; only LLM inference + embeddings egress, via OpenRouter with zero-data-retention routing.
- **Fail-closed auth:** every protected surface requires MFA (`aal2`); any error resolving MFA/RBAC
  denies access rather than defaulting open. Route guarding lives in `jarvis-app/proxy.ts`.
- **Binary RBAC, least privilege:** users start with **zero** tools; an admin explicitly grants each
  tool. Enforced in depth — app layer (`/api/chat`) **and** database Row Level Security.
- **Secrets isolation:** the service-role key lives only in server-only modules, never in the client
  bundle or any `NEXT_PUBLIC_*` variable.
- **SSRF-hardened web search:** `fetch_page_content` accepts only `http`/`https` and blocks private,
  loopback, link-local, and cloud-metadata addresses (re-checked after redirects).
- **Graceful degradation:** offline/timed-out MCP tools inject a controlled status instead of raw
  errors; the chat never crashes or leaks stack traces to the UI.

## Status

Phase 1 complete: self-hosted Supabase (auth + mandatory MFA + RBAC), streaming MCP-host chat, an
admin dashboard, and a default SearXNG-backed Web Search MCP server. Built **one checkpoint at a
time** per [docs/implementation-steps.md](docs/implementation-steps.md); see
[docs/implementation-log.md](docs/implementation-log.md) for the audit trail.

## License

Copyright © 2026 Sathish Raja Bommannan. **All rights reserved.**

This repository is public for viewing and evaluation only. You may not use, copy, modify, distribute
or deploy it without written permission. See [LICENSE](LICENSE) for the full terms.