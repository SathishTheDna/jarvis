import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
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
import { extractText, mediaKind, mimeFor, type MediaKind } from './extract.js'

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
    // Not a text/document type. Recognised media is catalogued as a
    // metadata-only pointer (spec §5.3); anything else is skipped.
    await catalogueMedia(absPath, ref)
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

/** Human-readable byte size, e.g. `3.2 MB`. */
function humanSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const rounded = unit === 0 ? value : Math.round(value * 10) / 10
  return `${rounded} ${units[unit]}`
}

/**
 * Build the short natural-language descriptor that is embedded for a media file
 * (spec §5.3). Its bytes are never decoded — only this metadata sentence is
 * vectorised, so semantic search can surface the file as a pointer.
 */
function buildMediaDescriptor(ref: FileRef, kind: MediaKind, mime: string, size: number): string {
  const where = ref.subfolder
    ? `in the knowledge folder "${ref.subfolder}"`
    : 'in the knowledge root folder'
  const label = `${kind[0]?.toUpperCase() ?? ''}${kind.slice(1)}`
  return (
    `${label} file "${ref.filename}" (${mime}, ${humanSize(size)}) ${where}. ` +
    `This is a media file catalogued as a metadata-only pointer — its contents are not indexed. ` +
    `Open it in the file explorer to view or play it.`
  )
}

/**
 * Catalogue a recognised media file as a single metadata-only pointer row
 * (spec §5.3). Non-media, non-text files are ignored. The descriptor's own hash
 * is the change key, so unchanged media is skipped on the boot re-scan without
 * ever reading the (potentially large) media bytes.
 */
async function catalogueMedia(absPath: string, ref: FileRef): Promise<void> {
  const kind = mediaKind(ref.filename)
  if (!kind) return // not recognised media — skip

  const { size } = await stat(absPath)
  const mime = mimeFor(ref.filename)
  const descriptor = buildMediaDescriptor(ref, kind, mime, size)
  const sha = createHash('sha256').update(descriptor).digest('hex')
  if ((await getDocumentSha(ref.filename, ref.subfolder)) === sha) {
    return
  }

  const [embedding] = await embedTexts([descriptor])
  const row: DocumentChunkRow = {
    content: descriptor,
    metadata: {
      filename: ref.filename,
      subfolder: ref.subfolder,
      mime,
      kind: 'media',
      mediaType: kind,
      size,
      sha,
    },
    embedding: embedding ?? [],
  }
  await replaceDocumentChunks(ref.filename, ref.subfolder, [row])
  console.log(`[ingest] ${ref.rel}: ${kind} catalogued (metadata-only)`)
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
