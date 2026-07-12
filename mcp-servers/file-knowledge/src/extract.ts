import { readFile } from 'node:fs/promises'
import path from 'node:path'

import mammoth from 'mammoth'
import * as XLSX from 'xlsx'

/**
 * Text extraction for the ingestion pipeline (spec §5.2). Plain-text formats are
 * read directly; Office documents are converted to plain text (`mammoth` for
 * `.docx`, SheetJS for spreadsheets). Anything else — notably media
 * (image/audio/video) — returns `null`, signalling the caller to skip byte-level
 * ingestion (media is catalogued as metadata-only in CP17, never embedded from
 * its bytes, per spec §5.3).
 */

/** Extensions read verbatim as UTF-8 text. */
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.text',
  '.md',
  '.markdown',
  '.log',
  '.csv',
  '.tsv',
  '.json',
])

const MIME_BY_EXTENSION: Record<string, string> = {
  '.txt': 'text/plain',
  '.text': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
}

/** Best-effort MIME type from a filename's extension. */
export function mimeFor(filename: string): string {
  return MIME_BY_EXTENSION[path.extname(filename).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Extract plain text from a file. Returns the text for supported document types
 * or `null` when the extension is not a text/document format (media or unknown).
 */
export async function extractText(absPath: string): Promise<string | null> {
  const ext = path.extname(absPath).toLowerCase()

  if (TEXT_EXTENSIONS.has(ext)) {
    return await readFile(absPath, 'utf8')
  }

  if (ext === '.docx') {
    const { value } = await mammoth.extractRawText({ path: absPath })
    return value
  }

  if (ext === '.xlsx' || ext === '.xls' || ext === '.xlsm') {
    // Read bytes ourselves and parse from the buffer: SheetJS's `readFile`
    // helper is unavailable in an ESM/esbuild runtime (it needs `fs` injected),
    // but `read` on a buffer always works.
    const buffer = await readFile(absPath)
    const workbook = XLSX.read(buffer, { type: 'buffer' })
    const parts: string[] = []
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName]
      if (!sheet) continue
      const csv = XLSX.utils.sheet_to_csv(sheet)
      if (csv.trim()) parts.push(`# ${sheetName}\n${csv}`)
    }
    return parts.join('\n\n')
  }

  return null
}
