import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { cn } from '@/lib/utils'

/**
 * Chat markdown renderer. Turns the raw markdown produced by the model (and
 * typed by the user) into styled HTML with clickable links. GitHub-Flavored
 * Markdown (tables, strikethrough, autolinks, task lists) is enabled via
 * `remark-gfm`. Colors inherit from the surrounding bubble so the same renderer
 * reads correctly on both the primary (user) and muted (assistant) backgrounds.
 */

const components: Components = {
  a: ({ node, ...props }) => (
    <a
      {...props}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="font-medium underline underline-offset-2 hover:opacity-80"
    />
  ),
  p: ({ node, ...props }) => <p {...props} className="whitespace-pre-wrap" />,
  ul: ({ node, ...props }) => <ul {...props} className="list-disc space-y-1 pl-5" />,
  ol: ({ node, ...props }) => <ol {...props} className="list-decimal space-y-1 pl-5" />,
  li: ({ node, ...props }) => <li {...props} className="marker:text-current" />,
  h1: ({ node, ...props }) => <h1 {...props} className="text-base font-semibold tracking-normal" />,
  h2: ({ node, ...props }) => <h2 {...props} className="text-sm font-semibold tracking-normal" />,
  h3: ({ node, ...props }) => <h3 {...props} className="text-sm font-medium tracking-normal" />,
  blockquote: ({ node, ...props }) => (
    <blockquote {...props} className="border-l-2 border-current/30 pl-3 italic opacity-90" />
  ),
  code: ({ node, className, children, ...props }) => {
    const isInline = !className?.includes('language-')
    if (isInline) {
      return (
        <code
          {...props}
          className="rounded bg-current/10 px-1 py-0.5 font-mono text-[0.85em]"
        >
          {children}
        </code>
      )
    }
    return (
      <code {...props} className={cn('font-mono text-[0.85em]', className)}>
        {children}
      </code>
    )
  },
  pre: ({ node, ...props }) => (
    <pre
      {...props}
      className="overflow-x-auto rounded-md bg-current/10 p-3 text-[0.85em] [&>code]:bg-transparent [&>code]:p-0"
    />
  ),
  table: ({ node, ...props }) => (
    <div className="overflow-x-auto">
      <table {...props} className="w-full border-collapse text-left" />
    </div>
  ),
  th: ({ node, ...props }) => (
    <th {...props} className="border border-current/20 px-2 py-1 font-semibold" />
  ),
  td: ({ node, ...props }) => (
    <td {...props} className="border border-current/20 px-2 py-1" />
  ),
}

export function Markdown({ children }: { children: string }) {
  return (
    <div className="space-y-2 break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  )
}
