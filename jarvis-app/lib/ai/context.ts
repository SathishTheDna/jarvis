import 'server-only'

import { generateText, type ModelMessage } from 'ai'

import { chatModel } from './provider'

/**
 * Chat-history guardrail (§5.3). Because history is session-only and the whole
 * transcript is re-sent every turn, an unbounded conversation would eventually
 * blow the context window. Rather than hard-truncating (which silently drops
 * facts), we condense the *older* turns into a running summary while keeping the
 * most recent turns verbatim. Token counts are estimated (no tokenizer needed at
 * this scale) via a conservative chars-per-token heuristic.
 *
 * The chat model's full window (`CHAT_MODEL_CONTEXT_LENGTH`) is shared by input
 * and output, so we budget it explicitly:
 *
 *   input budget = context length − reserved output − safety margin
 *
 * where the reserved output (`CHAT_MODEL_MAX_OUTPUT_TOKENS`) is also handed to
 * the model as its per-reply generation cap, and the safety margin absorbs the
 * system prompt plus estimation error. The newest turns (including the current
 * user prompt) are always kept verbatim; only what does not fit is summarized.
 */

const CHARS_PER_TOKEN = 4
// Slack for the system prompt + chars/token estimation error.
const SAFETY_MARGIN_TOKENS = 2_000
// Tokens set aside for (and the output cap of) the running summary itself.
const SUMMARY_RESERVE_TOKENS = 1_500

function intEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/** The chat model's full context window (input + output), in tokens. */
export function chatModelContextLength(): number {
  return intEnv('CHAT_MODEL_CONTEXT_LENGTH', 200_000)
}

/** Tokens reserved for the model's reply; also passed as the generation cap. */
export function chatModelMaxOutputTokens(): number {
  return intEnv('CHAT_MODEL_MAX_OUTPUT_TOKENS', 8_192)
}

/** Tokens available for the input (system + prior turns + current prompt). */
export function chatInputTokenBudget(): number {
  const budget = chatModelContextLength() - chatModelMaxOutputTokens() - SAFETY_MARGIN_TOKENS
  return Math.max(1_000, budget)
}

function contentToText(content: ModelMessage['content']): string {
  if (typeof content === 'string') return content
  return content
    .map((part) => ('text' in part && typeof part.text === 'string' ? part.text : `[${part.type}]`))
    .join(' ')
}

function estimateTokens(messages: ModelMessage[]): number {
  const chars = messages.reduce((sum, message) => sum + JSON.stringify(message.content).length, 0)
  return Math.ceil(chars / CHARS_PER_TOKEN)
}

async function summarize(messages: ModelMessage[]): Promise<string> {
  const transcript = messages
    .map((message) => `${message.role.toUpperCase()}: ${contentToText(message.content)}`)
    .join('\n')

  const { text } = await generateText({
    model: chatModel(),
    system:
      'Condense the following conversation into a concise summary that preserves ' +
      'facts, decisions, user preferences, and open questions. Use compact bullet ' +
      'points. Do not add information that is not present.',
    prompt: transcript,
    maxOutputTokens: SUMMARY_RESERVE_TOKENS,
  })

  return text.trim()
}

/**
 * Returns messages that fit the chat model's input budget. When over budget, the
 * oldest turns are replaced by a single summary `system` message while the newest
 * turns — always including the current user prompt — are kept verbatim. Room is
 * reserved for the summary itself so the result stays within budget.
 */
export async function applyContextGuardrail(messages: ModelMessage[]): Promise<ModelMessage[]> {
  const inputBudget = chatInputTokenBudget()
  if (messages.length <= 1 || estimateTokens(messages) <= inputBudget) {
    return messages
  }

  const keepBudget = Math.max(0, inputBudget - SUMMARY_RESERVE_TOKENS)
  const recent: ModelMessage[] = []
  let recentTokens = 0

  // Walk newest → oldest, always keeping at least the latest (current) turn.
  for (let i = messages.length - 1; i >= 0; i--) {
    const cost = estimateTokens([messages[i]])
    if (recent.length > 0 && recentTokens + cost > keepBudget) break
    recent.unshift(messages[i])
    recentTokens += cost
  }

  const older = messages.slice(0, messages.length - recent.length)
  if (older.length === 0) {
    return recent
  }

  const summary = await summarize(older)
  return [
    { role: 'system', content: `Summary of earlier conversation:\n${summary}` },
    ...recent,
  ]
}
