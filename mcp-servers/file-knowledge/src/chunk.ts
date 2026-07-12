import { getEncoding, type Tiktoken } from 'js-tiktoken'

/**
 * Token-based text chunking for embedding (spec §5.2: "semantic chunking, 512
 * tokens"). We use the `cl100k_base` encoding — the tokenizer shared by OpenAI's
 * `text-embedding-3-*` models — so a chunk's token count matches what the
 * embedding endpoint actually charges, and no chunk can overflow the model's
 * input limit. A sliding window with overlap preserves context across chunk
 * boundaries so a passage split mid-idea is still retrievable from either side.
 */

let encoder: Tiktoken | null = null

function getEncoder(): Tiktoken {
  if (!encoder) encoder = getEncoding('cl100k_base')
  return encoder
}

export interface ChunkOptions {
  /** Target chunk size in tokens. */
  chunkSize: number
  /** Number of tokens each chunk shares with the previous one. */
  chunkOverlap: number
}

/**
 * Split `text` into overlapping token windows and decode each back to a string.
 * Returns an empty array for empty/whitespace input.
 */
export function chunkText(text: string, { chunkSize, chunkOverlap }: ChunkOptions): string[] {
  const enc = getEncoder()
  const tokens = enc.encode(text)
  if (tokens.length === 0) return []

  // Guard against a non-advancing window (overlap >= size).
  const step = Math.max(1, chunkSize - chunkOverlap)
  const chunks: string[] = []

  for (let start = 0; start < tokens.length; start += step) {
    const window = tokens.slice(start, start + chunkSize)
    const chunk = enc.decode(window).trim()
    if (chunk) chunks.push(chunk)
    // The last window has been emitted once it reaches the end of the token list.
    if (start + chunkSize >= tokens.length) break
  }

  return chunks
}
