# Project Jarvis

A **sovereign, local-first AI assistant** for personal use and enterprise deployment.
All identity, metadata, files, and vector embeddings stay 100% local (Docker); only LLM inference and
embeddings leave the machine (via OpenRouter through the Vercel AI SDK).

Built on the **Model Context Protocol (MCP)**: a Next.js MCP Host with streaming chat, self-hosted
Supabase (auth + mandatory MFA + RBAC), and independent MCP servers — including a default
SearXNG-backed **Web Search** server.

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

See [LICENSE](LICENSE).