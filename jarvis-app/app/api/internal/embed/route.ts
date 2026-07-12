import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'

import { embeddingConfig } from '@/lib/ai/provider'

export const runtime = 'nodejs'
// Never cache — this is a pass-through to a live embedding provider.
export const dynamic = 'force-dynamic'

// OpenRouter's OpenAI-compatible embeddings endpoint. Fixed (no user input in
// the URL) so there is no SSRF surface — the only outbound call this route makes.
const OPENROUTER_EMBEDDINGS_URL = 'https://openrouter.ai/api/v1/embeddings'

// Defensive bounds on the request the (internal, token-gated) MCP server sends.
const MAX_TEXTS = 256
const MAX_TEXT_LENGTH = 200_000

interface OpenRouterEmbeddingResponse {
  data?: { index: number; embedding: number[] }[]
  error?: { message?: string }
}

/** Constant-time comparison of the presented internal token against the secret. */
function tokenAuthorized(presented: string | null): boolean {
  const expected = process.env.INTERNAL_API_TOKEN
  if (!expected || !presented) return false
  const a = Buffer.from(presented)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } })
}

/**
 * Host-side embedding proxy for the file-knowledge MCP server. That container
 * runs with ZERO internet egress (CP24) and holds no OpenRouter key; it POSTs
 * its text chunks here and the Host — which alone holds `OPENROUTER_API_KEY` —
 * embeds them. Gated by the shared `INTERNAL_API_TOKEN` (never exposed to the
 * browser or the LLM). Runs on Node, never cached.
 *
 * Contract: `POST { texts: string[] } -> { embeddings: number[][] }`, one vector
 * per input, in input order, each validated to the configured dimension count.
 */
export async function POST(request: Request): Promise<Response> {
  if (!tokenAuthorized(request.headers.get('x-internal-token'))) {
    return jsonError('unauthorized', 401)
  }

  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) {
    return jsonError('embedding provider not configured', 503)
  }

  let texts: unknown
  try {
    texts = ((await request.json()) as { texts?: unknown } | null)?.texts
  } catch {
    return jsonError('invalid JSON body', 400)
  }

  if (
    !Array.isArray(texts) ||
    texts.length === 0 ||
    texts.length > MAX_TEXTS ||
    !texts.every((t) => typeof t === 'string' && t.length > 0 && t.length <= MAX_TEXT_LENGTH)
  ) {
    return jsonError(`body must be { texts: string[] } (1..${MAX_TEXTS} non-empty items)`, 400)
  }

  const { modelId, dimensions } = embeddingConfig()

  let response: Response
  try {
    response = await fetch(OPENROUTER_EMBEDDINGS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: modelId, input: texts }),
    })
  } catch (error) {
    console.error('[embed] OpenRouter request failed:', error)
    return jsonError('embedding request failed', 502)
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    console.error(`[embed] OpenRouter ${response.status}: ${detail.slice(0, 300)}`)
    return jsonError('embedding provider error', 502)
  }

  const payload = (await response.json()) as OpenRouterEmbeddingResponse
  if (payload.error || !payload.data || payload.data.length !== texts.length) {
    console.error(
      '[embed] malformed OpenRouter response:',
      payload.error?.message ?? `got ${payload.data?.length ?? 0} vectors for ${texts.length} inputs`,
    )
    return jsonError('embedding provider error', 502)
  }

  // The endpoint may not preserve input order — sort by `index` before returning.
  const ordered = [...payload.data].sort((a, b) => a.index - b.index)
  for (const item of ordered) {
    if (item.embedding.length !== dimensions) {
      console.error(`[embed] dimension mismatch: got ${item.embedding.length}, expected ${dimensions}`)
      return jsonError('embedding dimension mismatch', 502)
    }
  }

  return NextResponse.json(
    { embeddings: ordered.map((item) => item.embedding) },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
