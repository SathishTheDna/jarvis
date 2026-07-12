import 'server-only'

import { createOpenRouter, type OpenRouterProvider } from '@openrouter/ai-sdk-provider'

/**
 * Provider-agnostic model resolution. Both chat and embeddings route through a
 * single OpenRouter provider; the concrete models are chosen entirely by env
 * (`CHAT_MODEL_ID` / `EMBEDDING_MODEL_ID`), so swapping models never touches code.
 */

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

function intEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

let provider: OpenRouterProvider | null = null

function getProvider(): OpenRouterProvider {
  if (!provider) {
    provider = createOpenRouter({ apiKey: requireEnv('OPENROUTER_API_KEY') })
  }
  return provider
}

/** The chat/completions model resolved from `CHAT_MODEL_ID`. */
export function chatModel() {
  // Enforce Zero Data Retention: `zdr` restricts routing to endpoints that do
  // not retain prompts, and `data_collection: 'deny'` refuses any provider that
  // would store request data — a fail-closed posture for a sovereign assistant.
  return getProvider().chat(requireEnv('CHAT_MODEL_ID'), {
    provider: { zdr: true, data_collection: 'deny' },
    // Ask OpenRouter to stream reasoning/thinking tokens (for reasoning-capable
    // models like the default google/gemini-3-flash-preview) so the Host can
    // surface them live in a collapsible panel — without this the reasoning
    // phase is silent and the answer only appears once thinking is done. Sent
    // via `extraBody` so we request the minimal `{ enabled: true }` form without
    // pinning a reasoning-token budget.
    extraBody: { reasoning: { enabled: true } },
  })
}

/** The text-embedding model resolved from `EMBEDDING_MODEL_ID` (used from CP9 on). */
export function embeddingModel() {
  return getProvider().textEmbeddingModel(requireEnv('EMBEDDING_MODEL_ID'))
}

/**
 * Embedding parameters that the retrieval/ingestion MCP servers (from CP9) must
 * agree on. `dimensions` MUST match the pgvector `vector(N)` column in each
 * server's database; `maxInputTokens` bounds ingestion chunk size so no chunk is
 * rejected by the model.
 */
export function embeddingConfig(): {
  modelId: string
  maxInputTokens: number
  dimensions: number
} {
  return {
    modelId: requireEnv('EMBEDDING_MODEL_ID'),
    maxInputTokens: intEnv('EMBEDDING_MODEL_MAX_INPUT_TOKENS', 8_191),
    dimensions: intEnv('EMBEDDING_MODEL_DIMENSIONS', 3_072),
  }
}
