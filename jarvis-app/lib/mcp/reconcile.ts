import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'

import type { Database } from '@/supabase-types'

/**
 * Every corpus row shares the single file-knowledge MCP endpoint (the server is
 * multi-corpus; the Host scopes results out-of-band via the `x-jarvis-corpora`
 * header in CP23). The registry stores the compose-internal hostname; the
 * loopback rewrite in {@link module:lib/mcp/registry} handles local dev.
 */
const FILE_KNOWLEDGE_ENDPOINT_URL = 'http://mcp-file-knowledge:3020/mcp'

/** LLM-facing manifest for a corpus row (also shown in the admin registry). */
function corpusDescription(name: string): string {
  return (
    `Semantic search over the private "${name}" knowledge corpus (files dropped ` +
    `into the watched Root Folder, ingested to pgvector). Prefer this authorized ` +
    `local knowledge over external web search when it can answer the question.`
  )
}

/**
 * Fetch the available corpus folders from the file-knowledge server's read-only
 * discovery endpoint. Returns `null` (not `[]`) when the server is unreachable or
 * misconfigured, so the caller can distinguish "server said zero folders" (safe to
 * deactivate stale rows) from "couldn't ask" (leave the registry untouched).
 */
async function fetchCorpora(): Promise<string[] | null> {
  const baseUrl = process.env.FILE_KNOWLEDGE_INTERNAL_URL
  const token = process.env.INTERNAL_API_TOKEN
  if (!baseUrl || !token) {
    console.warn(
      '[reconcile] FILE_KNOWLEDGE_INTERNAL_URL / INTERNAL_API_TOKEN not set; skipping corpora reconciliation',
    )
    return null
  }

  try {
    const res = await fetch(new URL('/internal/corpora', baseUrl), {
      headers: { 'x-internal-token': token },
      cache: 'no-store',
    })
    if (!res.ok) {
      console.error(`[reconcile] /internal/corpora returned HTTP ${res.status}`)
      return null
    }
    const body = (await res.json()) as { corpora?: unknown }
    if (!Array.isArray(body.corpora)) return null
    return body.corpora.filter((c): c is string => typeof c === 'string')
  } catch (error) {
    console.error('[reconcile] failed to reach file-knowledge /internal/corpora:', error)
    return null
  }
}

/**
 * Mirror the file-knowledge server's top-level corpus folders into the registry
 * (`public.tools`): one **default-OFF**, `is_active` row per folder. Folders that
 * disappeared are deactivated (never deleted, so existing per-user grants survive a
 * transient outage). New folders are opt-in — an admin must grant access explicitly.
 *
 * Best-effort and **never throws** into the request: any failure is logged and the
 * registry is left as-is. Must be called with the service-role admin client.
 */
export async function reconcileCorpora(admin: SupabaseClient<Database>): Promise<void> {
  const folders = await fetchCorpora()
  if (folders === null) return

  try {
    const { data: existing, error } = await admin
      .from('tools')
      .select('id, corpus, is_active')
      .not('corpus', 'is', null)
    if (error) {
      console.error('[reconcile] failed to load corpus rows:', error.message)
      return
    }

    const rows = existing ?? []
    const byCorpus = new Map(rows.map((row) => [row.corpus as string, row]))
    const wanted = new Set(folders)

    // Upsert one active row per present folder.
    for (const name of folders) {
      const row = byCorpus.get(name)
      if (!row) {
        const { error: insertError } = await admin.from('tools').insert({
          name,
          corpus: name,
          endpoint_url: FILE_KNOWLEDGE_ENDPOINT_URL,
          root_folder_path: `file:///data/files/${name}`,
          is_active: true,
          default_access: false,
          description: corpusDescription(name),
        })
        // 23505 = a concurrent reconcile inserted it first; benign.
        if (insertError && insertError.code !== '23505') {
          console.error(`[reconcile] failed to insert corpus "${name}":`, insertError.message)
        }
      } else if (row.is_active !== true) {
        await admin.from('tools').update({ is_active: true }).eq('id', row.id)
      }
    }

    // Deactivate rows whose folder disappeared (keep the row + its grants).
    for (const row of rows) {
      if (!wanted.has(row.corpus as string) && row.is_active === true) {
        await admin.from('tools').update({ is_active: false }).eq('id', row.id)
      }
    }
  } catch (error) {
    console.error('[reconcile] unexpected error reconciling corpora:', error)
  }
}
