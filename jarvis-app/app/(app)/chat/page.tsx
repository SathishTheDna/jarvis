'use client'

import { useEffect, useRef, useState } from 'react'

import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, type UIMessage } from 'ai'
import { Check, ChevronDown, Copy, Pencil, Sparkles } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Markdown } from '@/components/markdown'
import { CHAT_STORAGE_KEY, clearChatHistory } from '@/lib/chat-storage'
import { cn } from '@/lib/utils'

function loadMessages(): UIMessage[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.sessionStorage.getItem(CHAT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as UIMessage[]) : []
  } catch {
    return []
  }
}

function textOf(message: UIMessage): string {
  return message.parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('')
}

/** Collect the model's reasoning/thinking text and whether it is still streaming. */
function reasoningOf(message: UIMessage): { text: string; streaming: boolean } {
  let text = ''
  let streaming = false
  for (const part of message.parts) {
    if (part.type === 'reasoning') {
      text += part.text
      if (part.state === 'streaming') streaming = true
    }
  }
  return { text, streaming }
}

/**
 * Gemini-style foldable "thoughts" bar. Auto-expands while the model is actively
 * reasoning (so the thinking streams into view), then collapses once done — the
 * user can still toggle it open/closed at any time.
 */
function ReasoningPanel({ text, streaming }: { text: string; streaming: boolean }) {
  const [userToggled, setUserToggled] = useState<boolean | null>(null)
  const open = userToggled ?? streaming

  if (!text.trim() && !streaming) return null

  return (
    <div className="mb-1 w-full max-w-[85%]">
      <button
        type="button"
        onClick={() => setUserToggled(!open)}
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/60"
      >
        <Sparkles className={cn('size-3.5', streaming && 'animate-pulse')} />
        <span>{streaming ? 'Thinking…' : 'Show thinking'}</span>
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open ? (
        <div className="mt-1 border-l-2 border-border pl-3 text-xs leading-relaxed text-muted-foreground">
          <Markdown>{text || '…'}</Markdown>
        </div>
      ) : null}
    </div>
  )
}

/** Ghost "Copy" button with transient confirmation feedback. */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard may be blocked (insecure context / permissions); ignore.
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      onClick={onCopy}
      aria-label={copied ? 'Copied' : 'Copy message'}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  )
}

/**
 * Standalone "thinking" indicator shown in the gap between clicking Send and the
 * first streamed token, when no assistant message exists yet and the model has
 * not emitted any reasoning parts. Once real content starts streaming the
 * assistant bubble (or the reasoning panel) takes over and this disappears.
 */
function ThinkingIndicator() {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <Sparkles className="size-3.5 animate-pulse text-primary" />
      <span>Thinking</span>
      <span className="flex items-center gap-1">
        <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.3s]" />
        <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.15s]" />
        <span className="size-1.5 animate-bounce rounded-full bg-current" />
      </span>
    </div>
  )
}

export default function ChatPage() {
  const [input, setInput] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingText, setEditingText] = useState('')
  const hydratedRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  const { messages, sendMessage, setMessages, status, error, stop } = useChat({
    transport: new DefaultChatTransport({ api: '/api/chat' }),
  })

  // Restore session history after mount to avoid an SSR/CSR hydration mismatch.
  useEffect(() => {
    const saved = loadMessages()
    if (saved.length > 0) setMessages(saved)
    hydratedRef.current = true
  }, [setMessages])

  // Persist after hydration so the empty initial state never clobbers saved history.
  useEffect(() => {
    if (!hydratedRef.current) return
    try {
      window.sessionStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(messages))
    } catch {
      // sessionStorage may be unavailable (private mode / quota); ignore.
    }
  }, [messages])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [messages])

  const isStreaming = status === 'submitted' || status === 'streaming'
  const lastUserMessageId = [...messages]
    .reverse()
    .find((message) => message.role === 'user')?.id
  const lastMessageId = messages.at(-1)?.id

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    const text = input.trim()
    if (!text || isStreaming) return
    sendMessage({ text })
    setInput('')
  }

  function handleNewChat() {
    stop()
    setMessages([])
    setEditingId(null)
    setEditingText('')
    clearChatHistory()
  }

  function startEditing(message: UIMessage) {
    setEditingId(message.id)
    setEditingText(textOf(message))
  }

  function cancelEditing() {
    setEditingId(null)
    setEditingText('')
  }

  // Replace the edited user turn in place: drop it and everything after (its old
  // answer), then resend the new text so the assistant regenerates — never appends.
  function submitEdit(messageId: string) {
    const text = editingText.trim()
    if (!text || isStreaming) return
    const index = messages.findIndex((message) => message.id === messageId)
    if (index === -1) return
    setMessages(messages.slice(0, index))
    setEditingId(null)
    setEditingText('')
    sendMessage({ text })
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col">
      <div className="flex items-center justify-between px-4 py-3">
        <h1 className="text-sm font-semibold">Chat</h1>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleNewChat}
          disabled={messages.length === 0 && !isStreaming}
        >
          New Chat
        </Button>
      </div>

      <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto px-4 py-2">
        {messages.length === 0 ? (
          <p className="pt-16 text-center text-sm text-muted-foreground">
            Ask Jarvis anything to start the conversation.
          </p>
        ) : (
          messages.map((message) => {
            const isUser = message.role === 'user'
            const isEditing = editingId === message.id

            if (isUser && isEditing) {
              return (
                <div key={message.id} className="flex justify-end">
                  <div className="w-full max-w-[85%]">
                    <textarea
                      autoFocus
                      value={editingText}
                      onChange={(event) => setEditingText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault()
                          submitEdit(message.id)
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          cancelEditing()
                        }
                      }}
                      rows={3}
                      className="w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    />
                    <div className="mt-2 flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={cancelEditing}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => submitEdit(message.id)}
                        disabled={!editingText.trim() || isStreaming}
                      >
                        Save &amp; submit
                      </Button>
                    </div>
                  </div>
                </div>
              )
            }

            // Hide the toolbar on the assistant message that is actively streaming.
            const showToolbar = !(
              !isUser && isStreaming && message.id === lastMessageId
            )

            const text = textOf(message)
            const reasoning = isUser
              ? { text: '', streaming: false }
              : reasoningOf(message)
            // While an assistant turn is still only "thinking", there is no answer
            // text yet — don't render an empty bubble; the reasoning panel carries
            // the live feedback instead.
            const showBubble = isUser || text.length > 0

            return (
              <div
                key={message.id}
                className={cn('group flex flex-col', isUser ? 'items-end' : 'items-start')}
              >
                {!isUser ? (
                  <ReasoningPanel text={reasoning.text} streaming={reasoning.streaming} />
                ) : null}

                {!isUser &&
                !showBubble &&
                reasoning.text.length === 0 &&
                isStreaming &&
                message.id === lastMessageId ? (
                  <div className="flex items-center gap-1 rounded-lg bg-muted px-3 py-2 text-muted-foreground">
                    <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.3s]" />
                    <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.15s]" />
                    <span className="size-1.5 animate-bounce rounded-full bg-current" />
                  </div>
                ) : null}

                {showBubble ? (
                  <div
                    className={cn(
                      'max-w-[85%] rounded-lg px-3 py-2 text-sm',
                      isUser ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
                    )}
                  >
                    <Markdown>{text}</Markdown>
                  </div>
                ) : null}

                {showToolbar ? (
                  <div
                    className={cn(
                      'mt-1 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100',
                      isUser ? 'justify-end' : 'justify-start',
                    )}
                  >
                    <CopyButton text={textOf(message)} />
                    {isUser && message.id === lastUserMessageId && !isStreaming ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => startEditing(message)}
                        aria-label="Edit message"
                      >
                        <Pencil />
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })
        )}

        {status === 'submitted' && messages.at(-1)?.role === 'user' ? (
          <div className="flex flex-col items-start">
            <ThinkingIndicator />
          </div>
        ) : null}

        {error ? (
          <div className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error.message?.trim()
              ? error.message
              : 'Something went wrong while contacting the model. Please try again.'}
          </div>
        ) : null}
      </div>

      <div className="sticky bottom-0 bg-gradient-to-t from-background via-background to-transparent px-4 pt-6 pb-4">
        <form
          onSubmit={handleSubmit}
          className="mx-auto flex items-end gap-2 rounded-xl border border-input bg-card p-2 shadow-sm transition-colors focus-within:border-ring/60"
        >
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                handleSubmit(event)
              }
            }}
            placeholder="Message Jarvis…"
            rows={1}
            className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
          />
          {isStreaming ? (
            <Button type="button" variant="outline" size="sm" onClick={() => stop()}>
              Stop
            </Button>
          ) : (
            <Button type="submit" size="sm" disabled={!input.trim()}>
              Send
            </Button>
          )}
        </form>
      </div>
    </div>
  )
}
