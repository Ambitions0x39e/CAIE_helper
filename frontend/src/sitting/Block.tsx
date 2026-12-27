import type { ReactNode } from 'react'

/** One block of a page: a heading, what it holds, and a hairline between it
 * and the block above. */
export function Block({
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
    <section className="space-y-2 border-t border-hairline py-5 first:border-t-0 first:pt-0">
      <div className="flex items-baseline gap-2">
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
