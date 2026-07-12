'use client'

import { setToolAccess } from '../../actions'
import { HealthPill, useToolHealth } from '../../use-tool-health'

export type MatrixTool = {
  id: string
  name: string
  description: string | null
  isActive: boolean
  granted: boolean
}

/**
 * Per-user MCP access matrix. Each active server shows its live health and a
 * toggle switch that grants/revokes this user's access
 * (`public.user_tool_access`). Because `/api/chat` re-authorizes per request, a
 * toggle here changes the user's available tools on their next message.
 */
export function UserToolsMatrix({ userId, tools }: { userId: string; tools: MatrixTool[] }) {
  const { health } = useToolHealth()

  return (
    <ul className="divide-y divide-border rounded-xl border border-border bg-card">
      {tools.map((tool) => {
        const status = tool.isActive ? health[tool.id] ?? 'unknown' : 'offline'
        return (
          <li
            key={tool.id}
            className="flex items-center justify-between gap-4 px-5 py-4"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-3">
                <span className="truncate font-medium">{tool.name}</span>
                {tool.isActive ? (
                  <HealthPill status={status} />
                ) : (
                  <span className="text-xs font-medium text-muted-foreground">Deactivated</span>
                )}
              </div>
              {tool.description ? (
                <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                  {tool.description}
                </p>
              ) : null}
            </div>

            <form action={setToolAccess} className="shrink-0">
              <input type="hidden" name="userId" value={userId} />
              <input type="hidden" name="toolId" value={tool.id} />
              <input type="hidden" name="grant" value={tool.granted ? 'false' : 'true'} />
              <AccessToggle on={tool.granted} />
            </form>
          </li>
        )
      })}
      {tools.length === 0 && (
        <li className="px-5 py-6 text-sm text-muted-foreground">No MCP servers registered.</li>
      )}
    </ul>
  )
}

function AccessToggle({ on }: { on: boolean }) {
  return (
    <button
      type="submit"
      role="switch"
      aria-checked={on}
      aria-label={on ? 'Revoke access' : 'Grant access'}
      className="inline-flex items-center gap-2"
    >
      <span
        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
          on ? 'bg-emerald-500' : 'bg-input'
        }`}
      >
        <span
          className={`inline-block size-5 transform rounded-full bg-white shadow transition-transform ${
            on ? 'translate-x-5' : 'translate-x-0.5'
          }`}
        />
      </span>
      <span className="w-16 text-left text-xs text-muted-foreground">
        {on ? 'Granted' : 'No access'}
      </span>
    </button>
  )
}
