import { config } from './config.js'

/**
 * Text embeddings via OpenRouter (spec §5.2: "routed through OpenRouter"). The
 * standalone server calls the OpenAI-compatible `/embeddings` endpoint directly
 * rather than pulling in the Vercel AI SDK — the round-trip is a single POST and
 * this keeps the ingestion server lean. The model and dimensions are env-driven
 * (`EMBEDDING_MODEL_ID` / `EMBEDDING_DIMENSIONS`) so swapping models never
 * touches code, matching the Host's provider-agnostic contract.
 */

interface EmbeddingResponse {
  data?: { index: number; embedding: number[] }[]
  error?: { message?: string }
}

async function embedBatch(inputs: string[]): Promise<number[][]> {
  const response = await fetch(`${config.openrouterBaseUrl}/embeddings`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.openrouterApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: config.embeddingModelId, input: inputs }),
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`OpenRouter embeddings ${response.status}: ${detail.slice(0, 300)}`)
  }

  const payload = (await response.json()) as EmbeddingResponse
  if (payload.error) throw new Error(`OpenRouter embeddings error: ${payload.error.message ?? 'unknown'}`)
  if (!payload.data || payload.data.length !== inputs.length) {
    throw new Error(
      `OpenRouter embeddings returned ${payload.data?.length ?? 0} vectors for ${inputs.length} inputs`,
    )
  }

  // Order by `index` — the endpoint may not preserve input order.
  const ordered = [...payload.data].sort((a, b) => a.index - b.index)
  return ordered.map((item) => {
    if (item.embedding.length !== config.embeddingDimensions) {
      throw new Error(
        `Embedding dimension mismatch: got ${item.embedding.length}, expected ${config.embeddingDimensions}`,
      )
    }
    return item.embedding
  })
}

/**
 * Embed an array of text chunks, batching requests so a large file does not
 * exceed the endpoint's per-request token budget. Returns one vector per input,
 * in the same order.
 */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return []
  const batchSize = Math.max(1, config.embeddingBatchSize)
  const vectors: number[][] = []
  for (let start = 0; start < texts.length; start += batchSize) {
    const batch = texts.slice(start, start + batchSize)
    const embedded = await embedBatch(batch)
    vectors.push(...embedded)
  }
  return vectors
}
