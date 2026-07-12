import { config } from './config.js'

/**
 * Text embeddings via the Host's embedding proxy (CP24). This container has ZERO
 * internet egress and holds no OpenRouter key: it POSTs its text chunks to the
 * Host's `POST /api/internal/embed` endpoint, authenticated with the shared
 * `INTERNAL_API_TOKEN`, and the Host — which alone holds the provider key —
 * returns one vector per input. The model and dimensions are owned by the Host,
 * so swapping embedding models never touches this server.
 */

interface EmbedResponse {
  embeddings?: number[][]
  error?: string
}

async function embedBatch(inputs: string[]): Promise<number[][]> {
  const response = await fetch(new URL('/api/internal/embed', config.hostEmbedUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-token': config.internalApiToken,
    },
    body: JSON.stringify({ texts: inputs }),
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Host embed proxy ${response.status}: ${detail.slice(0, 300)}`)
  }

  const payload = (await response.json()) as EmbedResponse
  if (payload.error) throw new Error(`Host embed proxy error: ${payload.error}`)
  if (!payload.embeddings || payload.embeddings.length !== inputs.length) {
    throw new Error(
      `Host embed proxy returned ${payload.embeddings?.length ?? 0} vectors for ${inputs.length} inputs`,
    )
  }

  for (const embedding of payload.embeddings) {
    if (embedding.length !== config.embeddingDimensions) {
      throw new Error(
        `Embedding dimension mismatch: got ${embedding.length}, expected ${config.embeddingDimensions}`,
      )
    }
  }
  return payload.embeddings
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
