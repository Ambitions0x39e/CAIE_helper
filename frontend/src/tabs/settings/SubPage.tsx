import type { ReactNode } from 'react'
import { BackButton } from '../../ui/BackButton'

/** The frame every settings sub-page shares: a back row, then the content. */
export function SubPage({
  title,
  onBack,
  children,
}: {
  title: string
  onBack: () => void
  children: ReactNode
}) {
  return (
    // Capped, or a label and its control end up at opposite edges of the window.
    <div className="max-w-2xl space-y-5">
      <div className="flex items-center gap-2">
        <BackButton onClick={onBack} />
        <div className="text-section font-semibold">{title}</div>
      </div>
      <div className="space-y-5 border-t border-hairline pt-5">{children}</div>
    </div>
  )
}

/** A labelled control in the settings' two-column row form. */
export function Row({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <div className="min-w-40 flex-1">
        <div className="text-body">{label}</div>
        {hint && <div className="text-caption text-muted">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}
