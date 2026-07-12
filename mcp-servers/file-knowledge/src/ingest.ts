import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { chunkText } from './chunk.js'
import { config } from './config.js'
import {
  deleteDocument,
  getDocumentSha,
  replaceDocumentChunks,
  type DocumentChunkRow,
} from './db.js'
import { embedTexts } from './embeddings.js'
import { extractText, mimeFor } from './extract.js'

/**
 * The ingestion pipeline (spec §5.2): detect → extract → chunk → embed → upsert.
 * Called by the chokidar watcher for every add/change/unlink under the Root
 * Folder. Work is funnelled through a single-slot queue so ingestions never
 * overlap (no embedding storms, no racing writes to the same file's rows).
 */

/** File identity within the corpus: relative path split into folder + name. */
interface FileRef {
  /** Basename, e.g. `spec.docx`. */
  filename: string
  /** Posix-style folder relative to the Root Folder, e.g. `project_a/docs` ('' at root). */
  subfolder: string
  /** Full relative path for logging. */
  rel: string
}

function toFileRef(absPath: string): FileRef | null {
  const rel = path.relative(config.filesRoot, absPath).split(path.sep).join('/')
  if (!rel || rel.startsWith('..')) return null
  const dir = path.posix.dirname(rel)
  return { filename: path.posix.basename(rel), subfolder: dir === '.' ? '' : dir, rel }
}

let warnedDisabled = false
function ingestionEnabled(): boolean {
  if (config.databaseUrl && config.openrouterApiKey) return true
  if (!warnedDisabled) {
    warnedDisabled = true
    const missing = [
      config.databaseUrl ? null : 'DATABASE_URL',
      config.openrouterApiKey ? null : 'OPENROUTER_API_KEY',
    ]
      .filter(Boolean)
      .join(', ')
    console.warn(`[ingest] ingestion disabled — missing ${missing}`)
  }
  return false
}

/** Extract → chunk → embed → upsert a single file. Skips media/unsupported types. */
export async function ingestPath(absPath: string): Promise<void> {
  if (!ingestionEnabled()) return
  const ref = toFileRef(absPath)
  if (!ref) return

  const text = await extractText(absPath)
  if (text === null) {
    // Not a supported text/document type — media is catalogued in CP17, not here.
    return
  }

  // Skip re-embedding when the file's bytes are unchanged since the last ingest
  // (chokidar re-emits `add` for every file on startup). This keeps container
  // restarts cheap and avoids spending embedding credits on unchanged content.
  const raw = await readFile(absPath)
  const sha = createHash('sha256').update(raw).digest('hex')
  if ((await getDocumentSha(ref.filename, ref.subfolder)) === sha) {
    return
  }

  const trimmed = text.trim()
  if (!trimmed) {
    // File emptied — drop any stale chunks so the corpus reflects reality.
    await replaceDocumentChunks(ref.filename, ref.subfolder, [])
    console.log(`[ingest] ${ref.rel}: empty, cleared`)
    return
  }

  const chunks = chunkText(trimmed, {
    chunkSize: config.chunkSize,
    chunkOverlap: config.chunkOverlap,
  })
  const embeddings = await embedTexts(chunks)
  const mime = mimeFor(ref.filename)

  const rows: DocumentChunkRow[] = chunks.map((content, index) => ({
    content,
    metadata: {
      filename: ref.filename,
      subfolder: ref.subfolder,
      mime,
      kind: 'text',
      sha,
      chunk: index,
      chunks: chunks.length,
    },
    embedding: embeddings[index] ?? [],
  }))

  await replaceDocumentChunks(ref.filename, ref.subfolder, rows)
  console.log(`[ingest] ${ref.rel}: ${rows.length} chunk(s) embedded`)
}

/** Remove a deleted file's chunks from the corpus. */
export async function removePath(absPath: string): Promise<void> {
  if (!config.databaseUrl) return
  const ref = toFileRef(absPath)
  if (!ref) return
  await deleteDocument(ref.filename, ref.subfolder)
  console.log(`[ingest] ${ref.rel}: removed from corpus`)
}

/**
 * Single-slot task queue. Watcher events are appended and run one at a time in
 * order; a failing task is logged and never breaks the chain.
 */
let queue: Promise<void> = Promise.resolve()
export function enqueue(task: () => Promise<void>): void {
  queue = queue.then(task).catch((err) => {
    console.error('[ingest] task failed:', (err as Error).message)
  })
}
