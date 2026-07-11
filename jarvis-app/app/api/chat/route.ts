import { convertToModelMessages, stepCountIs, streamText, type UIMessage } from 'ai'

import { chatModel } from '@/lib/ai/provider'
import { applyContextGuardrail, chatModelMaxOutputTokens } from '@/lib/ai/context'
import { verifyAal2 } from '@/lib/auth/guards'
import { gatherAuthorizedTools, type McpToolBundle } from '@/lib/mcp/tools'

// Supabase cookie auth relies on `next/headers`, so this must run on Node.
export const runtime = 'nodejs'
export const maxDuration = 60

const SYSTEM_PROMPT = [
  'You are Jarvis, a sovereign, local-first personal AI assistant.',
  'Be concise, accurate, and helpful. If you are unsure, say so rather than guessing.',
  'Prefer your own local knowledge and the conversation so far. Use the web-search tools',
  '(search_web, then fetch_page_content for promising results) only as a FALLBACK — when the',
  'question needs current, real-time, or niche information you do not reliably know, or when the',
  'user explicitly asks you to search. When you do search, cite the source URLs you relied on.',
  'If a tool result reports it is unavailable (status "unavailable"), tell the user that web',
  'search is offline right now and answer from what you already know — never fabricate results.',
].join(' ')

const FRIENDLY_ERROR =
  'Sorry — I could not reach the language model right now. Please check the server ' +
  'configuration and try again.'

// Max steps per turn, allowing e.g. search_web → fetch_page_content → final answer.
const MAX_TOOL_STEPS = 5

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

    const baseOptions = {
      model: chatModel(),
      system: SYSTEM_PROMPT,
      messages: guarded,
      maxOutputTokens: chatModelMaxOutputTokens(),
      onFinish: async () => {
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
        })
      : streamText(baseOptions)

    return result.toUIMessageStreamResponse({
      onError: (error) => {
        // Never leak stack traces to the client; log server-side only.
        console.error('[api/chat] stream error:', error)
        return FRIENDLY_ERROR
      },
    })
  } catch (error) {
    // Setup-time failures (e.g. missing OPENROUTER_API_KEY) land here.
    console.error('[api/chat] setup error:', error)
    await toolBundle.close()
    return Response.json({ error: FRIENDLY_ERROR }, { status: 503 })
  }
}
