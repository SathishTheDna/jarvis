import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Per-request context threaded from the HTTP layer (index.ts) to the MCP tool
 * handlers (server.ts) via AsyncLocalStorage. The Host injects the caller's
 * authorized corpora out-of-band on every `/mcp` request (header
 * `x-jarvis-corpora`), so the LLM never sees — and can never widen — the set of
 * folders a user may search. Retrieval is fail-closed: no context ⇒ no corpora ⇒
 * empty results.
 */
export interface RequestContext {
  /** Corpora (top-level folder names) the caller is authorized to search. */
  corpora: string[]
}

const storage = new AsyncLocalStorage<RequestContext>()

/** Run `fn` with the given request context bound for its entire async chain. */
export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn)
}

/** The authorized corpora for the in-flight request, or `[]` outside a request. */
export function currentCorpora(): string[] {
  return storage.getStore()?.corpora ?? []
}

/**
 * Decode the `x-jarvis-corpora` request header — a base64-encoded JSON array of
 * corpus names — into a validated string list. Any malformed/absent value
 * yields `[]` (fail-closed), so a broken header can never widen access.
 */
export function decodeCorporaHeader(raw: string | undefined): string[] {
  if (!raw) return []
  try {
    const json = Buffer.from(raw, 'base64').toString('utf8')
    const parsed: unknown = JSON.parse(json)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
  } catch {
    return []
  }
}
