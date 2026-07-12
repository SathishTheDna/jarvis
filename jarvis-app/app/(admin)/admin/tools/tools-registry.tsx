'use client'

import { setToolActive } from '../actions'
import { HealthPill, useToolHealth } from '../use-tool-health'

export type RegistryTool = {
  id: string
  name: string
  endpointUrl: string
  description: string | null
  isActive: boolean
  corpus: string | null
}

/**
 * The global MCP registry (`public.tools`) with **real-time** Online/Offline
 * pinging. Each row shows the container's live health (polled from
 * `/api/admin/health`) and an activate/deactivate switch. Deactivating a server
 * is a global kill switch — it flips `is_active` only and never deletes the
 * underlying per-user grants.
 */
export function ToolsRegistry({ tools }: { tools: RegistryTool[] }) {
  const { health, checkedAt } = useToolHealth()

  return (
    <div className="rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-5 py-3">
        <div>
          <h2 className="text-sm font-semibold">Registered servers</h2>
          <p className="text-xs text-muted-foreground">
            Live status is pinged every few seconds.
          </p>
        </div>
        {checkedAt ? (
          <span className="text-[11px] text-muted-foreground">
            Updated {new Date(checkedAt).toLocaleTimeString()}
          </span>
        ) : null}
      </div>

      <ul className="divide-y divide-border">
        {tools.map((tool) => {
          const status = tool.isActive ? health[tool.id] ?? 'unknown' : 'offline'
          return (
            <li
              key={tool.id}
              className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-3">
                  <span className="truncate font-medium">{tool.name}</span>
                  {tool.corpus ? (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-600 dark:text-sky-400">
                      Corpus
                    </span>
                  ) : null}
                  {tool.isActive ? (
                    <HealthPill status={status} />
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <span className="size-2 rounded-full bg-muted-foreground/40" />
                      Deactivated
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-muted-foreground">{tool.endpointUrl}</p>
              </div>

              <form action={setToolActive} className="shrink-0">
                <input type="hidden" name="toolId" value={tool.id} />
                <input type="hidden" name="isActive" value={tool.isActive ? 'false' : 'true'} />
                <ToggleSwitch on={tool.isActive} label={tool.isActive ? 'Active' : 'Inactive'} />
              </form>
            </li>
          )
        })}
        {tools.length === 0 && (
          <li className="px-5 py-6 text-sm text-muted-foreground">No servers registered.</li>
        )}
      </ul>
    </div>
  )
}

/** A submit button styled as an accessible on/off pill toggle. */
function ToggleSwitch({ on, label }: { on: boolean; label: string }) {
  return (
    <button
      type="submit"
      role="switch"
      aria-checked={on}
      aria-label={`Toggle server (currently ${label})`}
      className="group inline-flex items-center gap-2"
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
      <span className="w-14 text-left text-xs text-muted-foreground">{label}</span>
    </button>
  )
}
