import { requireAdmin } from '@/lib/auth/guards'
import { createAdminClient } from '@/lib/supabase/admin'

import { setToolAccess, setToolActive } from '../actions'

/**
 * Admin → Tools. Two concerns from §8:
 *  1. The MCP registry (`public.tools`) — activate/deactivate each server.
 *  2. The binary RBAC matrix (`public.user_tool_access`) — toggle each user's
 *     access to each tool. Because `/api/chat` re-authorizes per request, a
 *     toggle here changes the user's available tools on their next message.
 */
export default async function AdminToolsPage() {
  await requireAdmin()

  const admin = createAdminClient()
  const [{ data: tools }, { data: users }, { data: access }] = await Promise.all([
    admin.from('tools').select('id, name, endpoint_url, is_active').order('name'),
    admin.from('users').select('id, email, role').order('email'),
    admin.from('user_tool_access').select('user_id, tool_id'),
  ])

  const toolList = tools ?? []
  const userList = users ?? []
  const granted = new Set((access ?? []).map((a) => `${a.user_id}:${a.tool_id}`))

  return (
    <section className="mx-auto w-full max-w-4xl space-y-10">
      <div>
        <h1 className="mb-1 text-lg font-semibold">MCP registry</h1>
        <p className="mb-6 text-sm text-muted-foreground">
          Active servers are eligible to be granted to users.
        </p>

        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-muted-foreground">
              <th className="py-2 pr-4 font-medium">Name</th>
              <th className="py-2 pr-4 font-medium">Endpoint</th>
              <th className="py-2 pr-4 font-medium">Status</th>
              <th className="py-2 font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            {toolList.map((tool) => {
              const active = tool.is_active === true
              return (
                <tr key={tool.id} className="border-b border-border/60">
                  <td className="py-2 pr-4">{tool.name}</td>
                  <td className="py-2 pr-4 text-muted-foreground">{tool.endpoint_url}</td>
                  <td className="py-2 pr-4">
                    <span className={active ? 'text-xs' : 'text-xs text-muted-foreground'}>
                      {active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="py-2">
                    <form action={setToolActive}>
                      <input type="hidden" name="toolId" value={tool.id} />
                      <input type="hidden" name="isActive" value={active ? 'false' : 'true'} />
                      <button
                        type="submit"
                        className="rounded border border-border px-2 py-1 text-xs hover:bg-foreground/5"
                      >
                        {active ? 'Deactivate' : 'Activate'}
                      </button>
                    </form>
                  </td>
                </tr>
              )
            })}
            {toolList.length === 0 && (
              <tr>
                <td colSpan={4} className="py-3 text-sm text-muted-foreground">
                  No tools registered.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div>
        <h2 className="mb-1 text-lg font-semibold">Per-user access</h2>
        <p className="mb-6 text-sm text-muted-foreground">
          Toggle each user&apos;s access to each tool. Changes apply on the user&apos;s next message.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th className="py-2 pr-4 font-medium">User</th>
                {toolList.map((tool) => (
                  <th key={tool.id} className="py-2 pr-4 font-medium">
                    {tool.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {userList.map((user) => (
                <tr key={user.id} className="border-b border-border/60">
                  <td className="py-2 pr-4">
                    {user.email}
                    {user.role === 'admin' && (
                      <span className="ml-2 rounded bg-foreground/10 px-1.5 py-0.5 text-[10px] font-medium">
                        admin
                      </span>
                    )}
                  </td>
                  {toolList.map((tool) => {
                    const isGranted = granted.has(`${user.id}:${tool.id}`)
                    return (
                      <td key={tool.id} className="py-2 pr-4">
                        <form action={setToolAccess}>
                          <input type="hidden" name="userId" value={user.id} />
                          <input type="hidden" name="toolId" value={tool.id} />
                          <input type="hidden" name="grant" value={isGranted ? 'false' : 'true'} />
                          <button
                            type="submit"
                            className={
                              isGranted
                                ? 'rounded border border-border bg-foreground/10 px-2 py-1 text-xs font-medium'
                                : 'rounded border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-foreground/5'
                            }
                          >
                            {isGranted ? 'On' : 'Off'}
                          </button>
                        </form>
                      </td>
                    )
                  })}
                </tr>
              ))}
              {userList.length === 0 && (
                <tr>
                  <td colSpan={toolList.length + 1} className="py-3 text-sm text-muted-foreground">
                    No users found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
