import Link from 'next/link'
import { ArrowRight, Users, Wrench } from 'lucide-react'

import { requireAdmin } from '@/lib/auth/guards'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * Admin dashboard landing. Two primary menus — Users and Tools — presented as
 * polished cards with live counts.
 */
export default async function AdminDashboardPage() {
  await requireAdmin()

  const admin = createAdminClient()
  const [{ count: userCount }, { count: toolCount }] = await Promise.all([
    admin.from('users').select('id', { count: 'exact', head: true }),
    admin.from('tools').select('id', { count: 'exact', head: true }).eq('is_active', true),
  ])

  return (
    <section className="mx-auto w-full max-w-4xl">
      <h1 className="text-xl font-semibold">Admin dashboard</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Manage people and the MCP tool registry for this Jarvis environment.
      </p>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <DashboardCard
          href="/admin/users"
          title="Users"
          description="Invite people, manage roles, remove accounts, and configure per-user tool access."
          count={userCount ?? 0}
          countLabel={userCount === 1 ? 'account' : 'accounts'}
          icon={<Users className="size-5" />}
        />
        <DashboardCard
          href="/admin/tools"
          title="Tools"
          description="The global MCP server registry with real-time health and activate/deactivate kill switches."
          count={toolCount ?? 0}
          countLabel={toolCount === 1 ? 'active server' : 'active servers'}
          icon={<Wrench className="size-5" />}
        />
      </div>
    </section>
  )
}

function DashboardCard({
  href,
  title,
  description,
  count,
  countLabel,
  icon,
}: {
  href: string
  title: string
  description: string
  count: number
  countLabel: string
  icon: React.ReactNode
}) {
  return (
    <Link
      href={href}
      className="group flex flex-col rounded-xl border border-border bg-card p-5 shadow-sm transition-colors hover:border-foreground/30"
    >
      <div className="flex items-center justify-between">
        <span className="flex size-10 items-center justify-center rounded-lg bg-foreground/10">
          {icon}
        </span>
        <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </div>
      <h2 className="mt-4 text-base font-semibold">{title}</h2>
      <p className="mt-1 flex-1 text-sm text-muted-foreground">{description}</p>
      <p className="mt-4 text-sm font-medium">
        {count} <span className="text-muted-foreground">{countLabel}</span>
      </p>
    </Link>
  )
}
