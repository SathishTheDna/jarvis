import { readFile } from 'node:fs/promises'
import path from 'node:path'

import mammoth from 'mammoth'
import * as XLSX from 'xlsx'

/**
 * Text extraction for the ingestion pipeline (spec §5.2). Plain-text formats are
 * read directly; Office documents are converted to plain text (`mammoth` for
 * `.docx`, SheetJS for spreadsheets). Anything else — notably media
 * (image/audio/video) — returns `null` from `extractText`; the caller then
 * catalogues recognised media as a metadata-only pointer (`mediaKind`, spec
 * §5.3) and skips everything else.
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

/** The three media families catalogued as metadata-only pointers (spec §5.3). */
export type MediaKind = 'image' | 'audio' | 'video'

/** Media extension → family. Bytes are never decoded or embedded (spec §5.3). */
const MEDIA_KIND_BY_EXTENSION: Record<string, MediaKind> = {
  // Images
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.svg': 'image',
  '.tif': 'image',
  '.tiff': 'image',
  '.heic': 'image',
  '.heif': 'image',
  '.avif': 'image',
  '.ico': 'image',
  // Audio
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.oga': 'audio',
  '.flac': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.opus': 'audio',
  '.wma': 'audio',
  // Video
  '.mp4': 'video',
  '.m4v': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.mkv': 'video',
  '.avi': 'video',
  '.wmv': 'video',
  '.mpeg': 'video',
  '.mpg': 'video',
  '.flv': 'video',
  '.3gp': 'video',
}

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
  // Images
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  // Audio
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.wma': 'audio/x-ms-wma',
  // Video
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.flv': 'video/x-flv',
  '.3gp': 'video/3gpp',
}

/** Best-effort MIME type from a filename's extension. */
export function mimeFor(filename: string): string {
  return MIME_BY_EXTENSION[path.extname(filename).toLowerCase()] ?? 'application/octet-stream'
}

/** The media family for a filename, or `null` when it is not recognised media. */
export function mediaKind(filename: string): MediaKind | null {
  return MEDIA_KIND_BY_EXTENSION[path.extname(filename).toLowerCase()] ?? null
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
