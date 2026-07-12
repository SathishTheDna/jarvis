import 'server-only'

/**
 * Resilience wrapper for MCP tool interactions (§12.1). Any authorized MCP
 * server may be offline, unreachable, or slow; the Host must never throw that
 * into the chat. Instead we bound every call with a timeout and convert a
 * throw/timeout into a controlled *status object* that can be injected back
 * into the model's context, so the LLM naturally tells the user the tool is
 * unavailable — without fabricating data.
 */

/** Why a tool could not be reached. */
export type UnavailableReason = 'offline' | 'timeout' | 'error'

/** Controlled result injected into the model context when a tool call fails. */
export type ToolUnavailable = {
  status: 'unavailable'
  tool: string
  reason: UnavailableReason
  /**
   * Human-readable sentence the model can relay to the user verbatim. Kept
   * alongside the machine `reason` so the LLM apologizes naturally without
   * having to interpret an error code.
   */
  message: string
}

/** Map a failure reason to a plain-language sentence for the model to relay. */
function reasonMessage(tool: string, reason: UnavailableReason): string {
  switch (reason) {
    case 'offline':
      return `The "${tool}" server is currently offline or unreachable.`
    case 'timeout':
      return `The "${tool}" server took too long to respond and the request was aborted.`
    default:
      return `The "${tool}" server returned an unexpected error.`
  }
}

/** Default per-call budget; overridable via `MCP_TOOL_TIMEOUT_MS`. */
const DEFAULT_TIMEOUT_MS = 10_000

function timeoutBudget(explicit?: number): number {
  if (typeof explicit === 'number' && explicit > 0) {
    return explicit
  }
  const parsed = Number.parseInt(process.env.MCP_TOOL_TIMEOUT_MS ?? '', 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS
}

/** Network-level failures that mean the dependency is down / unreachable. */
const OFFLINE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
])

function classifyReason(error: unknown): UnavailableReason {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && OFFLINE_CODES.has(code)) {
      return 'offline'
    }
    const cause = (error as { cause?: unknown }).cause
    if (cause && cause !== error) {
      const causeReason = classifyReason(cause)
      if (causeReason === 'offline') {
        return 'offline'
      }
    }
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && /fetch failed|network|econnrefused|refused|unreachable/i.test(message)) {
      return 'offline'
    }
  }
  return 'error'
}

class TimeoutError extends Error {
  constructor() {
    super('MCP tool call timed out')
    this.name = 'TimeoutError'
  }
}

/**
 * Run an MCP interaction with a bounded timeout, catching any failure and
 * returning a `ToolUnavailable` status instead of re-throwing. On success the
 * resolved value passes straight through, so `wrap` is transparent for the
 * happy path.
 *
 * The wrapped function receives an `AbortSignal` that fires on timeout, so
 * fetch/transport calls that honour it are cancelled promptly.
 */
export async function wrap<T>(
  tool: string,
  fn: (signal: AbortSignal) => Promise<T>,
  options: { timeoutMs?: number } = {},
): Promise<T | ToolUnavailable> {
  const budget = timeoutBudget(options.timeoutMs)
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      reject(new TimeoutError())
    }, budget)
  })

  try {
    return await Promise.race([fn(controller.signal), timeout])
  } catch (error) {
    const reason: UnavailableReason = timedOut ? 'timeout' : classifyReason(error)
    // Observability: log the offline/timeout event server-side for the audit
    // trail without leaking internals to the client (§12.1).
    console.error(`[mcp] tool "${tool}" unavailable (${reason})`, error)
    return { status: 'unavailable', tool, reason, message: reasonMessage(tool, reason) }
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

/** Type guard: did an interaction degrade to an "unavailable" status? */
export function isUnavailable(value: unknown): value is ToolUnavailable {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { status?: unknown }).status === 'unavailable'
  )
}
