import type { ReactNode } from 'react'

/** A list on a page: its heading, how many it holds, and what applies to all
 * of it at the far end. */
export function Section({
  title,
  count,
  action,
  children,
}: {
  title: string
  count?: number
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section>
      <div className="flex h-8 items-baseline gap-2">
        <h2 className="text-subhead font-semibold">{title}</h2>
        {count !== undefined && (
          <span className="text-caption text-faint tabular-nums">{count}</span>
        )}
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  )
}
