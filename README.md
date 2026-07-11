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
| [docs/getting-started.md](docs/getting-started.md) | **Start here** — clone-to-running setup: servers, env, first user, MFA login. |
| [docs/jarvis-description.md](docs/jarvis-description.md) | Master technical specification (source of truth). |
| [docs/jarvis-app-description.md](docs/jarvis-app-description.md) | MCP Host (Next.js app) implementation plan. |
| [docs/supabase-description.md](docs/supabase-description.md) | Supabase / database tier architecture. |
| [docs/implementation-steps.md](docs/implementation-steps.md) | Checkpoint-by-checkpoint build plan with tests. |
| [docs/temp-claude-questions-and-answers.md](docs/temp-claude-questions-and-answers.md) | Resolved planning-decision log. |

## Status

Planning complete. Implementation proceeds **one checkpoint at a time** per
[docs/implementation-steps.md](docs/implementation-steps.md) — each checkpoint is built, verified,
and committed before the next begins.

## License

See [LICENSE](LICENSE).