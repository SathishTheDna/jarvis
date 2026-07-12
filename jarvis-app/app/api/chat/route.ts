import {
  convertToModelMessages,
  generateObject,
  jsonSchema,
  NoSuchToolError,
  smoothStream,
  stepCountIs,
  streamText,
  type ToolCallRepairFunction,
  type ToolSet,
  type UIMessage,
} from 'ai'

import { chatModel } from '@/lib/ai/provider'
import { applyContextGuardrail, chatModelMaxOutputTokens } from '@/lib/ai/context'
import { verifyAal2 } from '@/lib/auth/guards'
import { gatherAuthorizedTools, type McpToolBundle } from '@/lib/mcp/tools'

// Supabase cookie auth relies on `next/headers`, so this must run on Node.
export const runtime = 'nodejs'
export const maxDuration = 60

// Always-on persona. The tool-specific guidance is appended conditionally below
// so the model is never told to call a tool it does not actually have.
const BASE_SYSTEM_PROMPT = [
  'You are Jarvis, a sovereign, local-first personal AI assistant.',
  'Be concise, accurate, and helpful. If you are unsure, say so rather than guessing.',
  'Prefer your own local knowledge and the conversation so far.',
].join(' ')

// Appended ONLY when the user actually has web-search tools this turn.
const WEB_SEARCH_GUIDANCE = [
  'You have web-search tools available. Use them (search_web, then fetch_page_content for',
  'promising results) only as a FALLBACK — when the question needs current, real-time, or niche',
  'information you do not reliably know, or when the user explicitly asks you to search. When you',
  'do search, cite the source URLs you relied on. If a tool result reports it is unavailable',
  '(status "unavailable"), tell the user that web search is offline right now and answer from what',
  'you already know — never fabricate results.',
].join(' ')

// Appended when the user has NO tools this turn (e.g. web search disabled by an
// admin). Telling the model plainly that it has no tools stops it from emitting
// a hallucinated tool call (which the SDK would surface as an error).
const NO_TOOLS_GUIDANCE = [
  'You have NO external tools available this turn (web search is disabled for this account).',
  'Do NOT attempt to call any tool such as search_web or fetch_page_content. Answer only from your',
  'own knowledge and the conversation so far. If a question needs current or real-time information',
  'you do not have, say plainly that you cannot look it up right now — never pretend to search or',
  'fabricate sources.',
].join(' ')

const FRIENDLY_ERROR =
  'Sorry — I could not reach the language model right now. Please check the server ' +
  'configuration and try again.'

// Max steps per turn, allowing e.g. search_web → fetch_page_content → final answer.
const MAX_TOOL_STEPS = 5

/**
 * Map an upstream/model failure to a friendly, human-readable sentence for the
 * chat UI. Never leaks a raw stack trace to the client (§12); the full error is
 * always logged server-side by the caller.
 */
function toFriendlyMessage(error: unknown): string {
  const status =
    error && typeof error === 'object'
      ? (error as { statusCode?: unknown; status?: unknown }).statusCode ??
        (error as { statusCode?: unknown; status?: unknown }).status
      : undefined
  const text = [
    error instanceof Error ? error.message : typeof error === 'string' ? error : '',
    error && typeof error === 'object'
      ? String((error as { responseBody?: unknown }).responseBody ?? '')
      : '',
  ]
    .join(' ')
    .toLowerCase()

  if (status === 429 || /rate.?limit|too many requests|quota/.test(text)) {
    return 'The AI provider is rate-limited right now. Please wait a moment and try again.'
  }
  if (
    status === 502 ||
    status === 503 ||
    status === 500 ||
    /overloaded|temporarily unavailable|bad gateway|service unavailable/.test(text)
  ) {
    return 'The AI provider is temporarily overloaded. Please try again in a moment.'
  }
  // OpenRouter Zero-Data-Retention routing failure: no privacy-compliant
  // endpoint could serve the request (surfaces as a 404 / "no endpoints").
  if (status === 404 || /no endpoints|no allowed providers|data policy|zdr|zero.?data/.test(text)) {
    return 'No privacy-compliant AI endpoint is available for this request right now. Please try again later.'
  }
  return FRIENDLY_ERROR
}

/**
 * Give the model a chance to self-correct a malformed tool call instead of
 * crashing the stream (§12.1, checklist #4). Only invoked by the SDK when a tool
 * call fails to parse:
 *  - NoSuchToolError — the model named a tool it does not have (e.g. a tool the
 *    user is no longer authorized for). We cannot map it to a real tool, so we
 *    return null; the SDK then feeds the error back as a `tool-error` result the
 *    model reads on the next step, never a thrown exception.
 *  - InvalidToolInputError (Zod validation) — we ask the model to re-emit valid
 *    arguments that satisfy the tool's schema so it can autonomously retry.
 */
function makeRepairToolCall(tools: ToolSet): ToolCallRepairFunction<ToolSet> {
  return async ({ toolCall, inputSchema, error }) => {
    if (NoSuchToolError.isInstance(error)) {
      return null
    }
    if (!(toolCall.toolName in tools)) {
      return null
    }
    try {
      const schema = jsonSchema(await inputSchema({ toolName: toolCall.toolName }))
      const { object: repairedInput } = await generateObject({
        model: chatModel(),
        schema,
        prompt: [
          `The tool "${toolCall.toolName}" was called with arguments that failed schema validation.`,
          `Invalid arguments: ${toolCall.input}`,
          'Return a corrected arguments object that satisfies the tool schema.',
        ].join('\n'),
      })
      return { ...toolCall, input: JSON.stringify(repairedInput) }
    } catch (repairError) {
      // Repair is best-effort: if the fixer model itself fails, fall back to
      // surfacing the original validation error to the model as a tool-error.
      console.error('[api/chat] tool-call repair failed', repairError)
      return null
    }
  }
}

export async function POST(req: Request) {
  // Fail-closed RBAC/MFA gate: no verified aal2 session → no model access.
  const auth = await verifyAal2()
  if (!auth.ok) {
    return Response.json({ error: 'Authentication required.' }, { status: 401 })
  }

  let messages: UIMessage[]
  try {
    const body = (await req.json()) as { messages?: UIMessage[] }
    messages = body.messages ?? []
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 })
  }

  const userId = typeof auth.claims.sub === 'string' ? auth.claims.sub : ''

  // Resolve the user's display name (own-row read under RLS at aal2) so Jarvis can
  // address them naturally. Best-effort: a missing name simply omits the guidance.
  let userName: string | null = null
  if (userId) {
    const { data: profile } = await auth.supabase
      .from('users')
      .select('name')
      .eq('id', userId)
      .single()
    userName = profile?.name ?? null
  }

  // Discover the user's authorized MCP tools (registry → RBAC → connect). Fail
  // closed WITHOUT denial of service: a registry/RBAC failure degrades to zero
  // tools rather than blocking the chat entirely.
  let toolBundle: McpToolBundle = { tools: {}, close: async () => {} }
  try {
    toolBundle = await gatherAuthorizedTools(auth.supabase, userId)
  } catch (error) {
    console.error('[api/chat] tool discovery failed; continuing without tools', error)
  }

  try {
    const guarded = await applyContextGuardrail(await convertToModelMessages(messages))
    const hasTools = Object.keys(toolBundle.tools).length > 0

    // Personalize: tell the model the user's name so it can address them naturally.
    const userContext = userName ? ` The user's name is ${userName}; address them by their name when it feels natural.` : ''
    const systemPrompt =
      (hasTools ? `${BASE_SYSTEM_PROMPT} ${WEB_SEARCH_GUIDANCE}` : `${BASE_SYSTEM_PROMPT} ${NO_TOOLS_GUIDANCE}`) +
      userContext

    // Close the transport(s) exactly once, whichever way the stream ends:
    // normal finish, error, or client abort (browser tab closed mid-stream).
    // `toolBundle.close()` is idempotent so overlapping callbacks are safe and
    // no MCP connection is leaked (§5.2, checklist #5).
    const baseOptions = {
      model: chatModel(),
      system: systemPrompt,
      messages: guarded,
      maxOutputTokens: chatModelMaxOutputTokens(),
      // Smooth the token stream (text AND reasoning) into a steady word-by-word
      // flow so the UI renders a live typewriter effect even when the upstream
      // endpoint delivers a few large chunks instead of many small deltas.
      experimental_transform: smoothStream({ chunking: 'word' }),
      // Propagate the client disconnect so streamText aborts promptly instead of
      // running to completion against a browser that is already gone.
      abortSignal: req.signal,
      onFinish: async () => {
        await toolBundle.close()
      },
      onAbort: async () => {
        console.warn('[api/chat] stream aborted by client; releasing MCP transports')
        await toolBundle.close()
      },
      onError: async ({ error }: { error: unknown }) => {
        // Close on stream failure too (idempotent) so no transport leaks.
        console.error('[api/chat] stream error:', error)
        await toolBundle.close()
      },
    }

    // Only advertise a tool surface when the user actually has one, so the model
    // never sees an empty tools list.
    const result = hasTools
      ? streamText({
          ...baseOptions,
          tools: toolBundle.tools,
          stopWhen: stepCountIs(MAX_TOOL_STEPS),
          repairToolCall: makeRepairToolCall(toolBundle.tools),
        })
      : streamText(baseOptions)

    return result.toUIMessageStreamResponse({
      // Stream the model's reasoning/thinking parts to the client so the UI can
      // show them live in a collapsible panel (default is already true; kept
      // explicit as this is a deliberate product decision).
      sendReasoning: true,
      onError: (error) => {
        // Never leak stack traces to the client; log server-side only and map
        // to a friendly, human-readable message for the chat UI (checklist #3).
        console.error('[api/chat] stream error:', error)
        return toFriendlyMessage(error)
      },
    })
  } catch (error) {
    // Setup-time failures (e.g. missing OPENROUTER_API_KEY) land here.
    console.error('[api/chat] setup error:', error)
    await toolBundle.close()
    return Response.json({ error: toFriendlyMessage(error) }, { status: 503 })
  }
}
