'use client'

import { useActionState, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronRight, Loader2, Trash2, UserPlus } from 'lucide-react'

import { Button } from '@/components/ui/button'

import { createUser, removeUser, setUserRole, type ActionResult, type CredentialResult } from '../actions'
import { TempPasswordDialog } from '../temp-password-dialog'

export type RosterUser = {
  id: string
  email: string
  name: string | null
  role: 'admin' | 'user'
  createdAt: string | null
  toolCount: number
}

const inputClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * The user roster with quick actions: create (out-of-band, with a one-time
 * temporary password), promote/demote (with a self-demotion lockout), remove,
 * and a row link into each user's per-tool configuration.
 */
export function UsersRoster({ users, callerId }: { users: RosterUser[]; callerId: string }) {
  const [createOpen, setCreateOpen] = useState(false)

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Users</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {users.length} {users.length === 1 ? 'account' : 'accounts'}. Click a
            user to configure their tools.
          </p>
        </div>
        <Button onClick={() => setCreateOpen((v) => !v)} size="sm">
          <UserPlus className="size-4" />
          Create user
        </Button>
      </div>

      {createOpen ? <CreateUserPanel onClose={() => setCreateOpen(false)} /> : null}

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <ul className="divide-y divide-border">
          {users.map((user) => (
            <RosterRow key={user.id} user={user} callerId={callerId} />
          ))}
          {users.length === 0 && (
            <li className="px-5 py-6 text-sm text-muted-foreground">No users yet.</li>
          )}
        </ul>
      </div>
    </div>
  )
}

function CreateUserPanel({ onClose }: { onClose: () => void }) {
  const router = useRouter()
  const [dismissed, setDismissed] = useState(false)
  const [state, formAction, pending] = useActionState<CredentialResult | null, FormData>(
    createUser,
    null,
  )

  const showDialog = state?.ok === true && !dismissed

  return (
    <form
      action={formAction}
      className="rounded-xl border border-border bg-card p-5 shadow-sm"
    >
      <h2 className="text-sm font-semibold">Create a new user</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        A temporary password is generated for you to share securely. The user must
        set their own password and enroll TOTP MFA. New users start with no tool
        access. The name is set now and cannot be changed later.
      </p>
      <div className="mt-3 flex flex-col gap-2">
        <input
          type="text"
          name="name"
          required
          maxLength={60}
          placeholder="Name (e.g. Ada Lovelace)"
          className={inputClass}
        />
        <input
          type="email"
          name="email"
          required
          placeholder="person@example.com"
          className={inputClass}
        />
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={pending} className="flex-1">
            {pending ? <Loader2 className="size-4 animate-spin" /> : null}
            Create user
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onClose} className="flex-1">
            Cancel
          </Button>
        </div>
      </div>
      {state && !state.ok ? (
        <p role="status" className="mt-2 text-xs text-destructive">
          {state.message}
        </p>
      ) : null}

      {showDialog ? (
        <TempPasswordDialog
          title="Account created"
          email={state.email}
          password={state.tempPassword}
          onClose={() => {
            setDismissed(true)
            onClose()
            router.refresh()
          }}
        />
      ) : null}
    </form>
  )
}

function RosterRow({ user, callerId }: { user: RosterUser; callerId: string }) {
  const isSelf = user.id === callerId

  return (
    <li className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-foreground/[0.03]">
      <Link href={`/admin/users/${user.id}`} className="flex min-w-0 flex-1 items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground/10 text-sm font-medium uppercase">
          {(user.name ?? user.email).charAt(0)}
        </span>
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <span className="truncate font-medium">{user.name ?? user.email}</span>
            <RoleBadge role={user.role} />
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {user.email} · {user.toolCount} {user.toolCount === 1 ? 'tool' : 'tools'} granted
          </span>
        </span>
      </Link>

      <div className="flex shrink-0 items-center gap-2">
        <RoleForm user={user} isSelf={isSelf} />
        <RemoveForm user={user} isSelf={isSelf} />
        <Link
          href={`/admin/users/${user.id}`}
          aria-label="Configure tools"
          className="text-muted-foreground hover:text-foreground"
        >
          <ChevronRight className="size-4" />
        </Link>
      </div>
    </li>
  )
}

function RoleBadge({ role }: { role: 'admin' | 'user' }) {
  return role === 'admin' ? (
    <span className="rounded bg-foreground/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
      admin
    </span>
  ) : (
    <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
      user
    </span>
  )
}

function RoleForm({ user, isSelf }: { user: RosterUser; isSelf: boolean }) {
  const isAdmin = user.role === 'admin'
  // Self-demotion is blocked in the action; hide the control for clarity.
  if (isSelf && isAdmin) {
    return <span className="text-xs text-muted-foreground">You</span>
  }
  return (
    <form action={setUserRole}>
      <input type="hidden" name="userId" value={user.id} />
      <input type="hidden" name="role" value={isAdmin ? 'user' : 'admin'} />
      <Button type="submit" size="sm" variant="outline">
        {isAdmin ? 'Demote' : 'Promote'}
      </Button>
    </form>
  )
}

function RemoveForm({ user, isSelf }: { user: RosterUser; isSelf: boolean }) {
  const router = useRouter()
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    async (prev, formData) => {
      const result = await removeUser(prev, formData)
      if (result.ok) router.refresh()
      return result
    },
    null,
  )

  if (isSelf) return null

  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (!confirm(`Remove ${user.email}? Their account will be permanently deleted.`)) {
          e.preventDefault()
        }
      }}
    >
      <input type="hidden" name="userId" value={user.id} />
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={pending}
        title={state && !state.ok ? state.message : 'Remove user'}
        className="text-destructive hover:bg-destructive/10"
      >
        {pending ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
      </Button>
    </form>
  )
}
