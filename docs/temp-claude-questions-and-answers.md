# Jarvis — Open Questions & Answers

> **How this file works:** I ask questions below. Write your reply directly under each question after
> **A:**. When a question is fully resolved with no follow-up, I delete it. When a question spawns a
> follow-up, I keep the original decision + the follow-up here as a trace until the whole thread is
> resolved.
>
> **Status:** ✅ **All questions (Q1–Q10) are resolved** and folded into
> [jarvis-app-description.md](jarvis-app-description.md) (see its Appendix A for the full decision
> log). No open questions remain. The master [jarvis-description.md](jarvis-description.md) has also
> been updated (documents → per-server pgvector container, `vector(3072)`, embeddings via OpenRouter).

---

_No open questions. Planning complete — ready to begin implementation._

---

## Finalized decisions added after Q&A (no open questions)

- **Default Web Search capability** — added as an **independent MCP server**
  (`mcp-servers/web-search/`), never hardcoded into the Host/AI SDK. Engine = self-hosted **SearXNG**
  (`format=json`); scraping via **Playwright → Readability → Turndown** (HTML → clean Markdown). Two
  narrowly-scoped tools: `search_web` (titles/URLs/snippets) and `fetch_page_content` (clean markdown
  of one URL). Gets its **own Postgres DB** (Q4 = A), is **auto-registered** in `public.tools`, and is
  **granted to admins by default** (ON out-of-the-box). **Graceful offline** injects a controlled
  status message; scraper is **SSRF-hardened**. **Local file search remains the priority.** Reflected
  in [jarvis-description.md](jarvis-description.md) §9,
  [jarvis-app-description.md](jarvis-app-description.md) §5.7, and
  [supabase-description.md](supabase-description.md) §§5–7.
- **Repo hygiene:** `.gitignore` added at root and in `jarvis-app/`, `supabase/`, `mcp-servers/`.
- **Build plan:** [implementation-steps.md](implementation-steps.md) defines the
  checkpoint-by-checkpoint execution with Git commit checkpoints and test scripts.