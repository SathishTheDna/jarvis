import { convertToModelMessages, streamText, type UIMessage } from 'ai'

import { chatModel } from '@/lib/ai/provider'
import { applyContextGuardrail, chatModelMaxOutputTokens } from '@/lib/ai/context'
import { verifyAal2 } from '@/lib/auth/guards'

// Supabase cookie auth relies on `next/headers`, so this must run on Node.
export const runtime = 'nodejs'
export const maxDuration = 60

const SYSTEM_PROMPT = [
  'You are Jarvis, a sovereign, local-first personal AI assistant.',
  'Be concise, accurate, and helpful. If you are unsure, say so rather than guessing.',
  'You have no tools yet; answer from your own knowledge and the conversation so far.',
].join(' ')

const FRIENDLY_ERROR =
  'Sorry — I could not reach the language model right now. Please check the server ' +
  'configuration and try again.'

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

  try {
    const guarded = await applyContextGuardrail(await convertToModelMessages(messages))

    const result = streamText({
      model: chatModel(),
      system: SYSTEM_PROMPT,
      messages: guarded,
      maxOutputTokens: chatModelMaxOutputTokens(),
    })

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
    return Response.json({ error: FRIENDLY_ERROR }, { status: 503 })
  }
}
