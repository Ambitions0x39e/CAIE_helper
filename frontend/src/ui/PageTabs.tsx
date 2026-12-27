import { motion } from 'motion/react'
import { type ReactNode, useId } from 'react'
import { SETTLE_FAST } from './motion'

/** The pages inside a tab, as words on a rule with the one on screen underlined.
 *
 * `disabled` greys a word out rather than removing it: 批改's steps have to stay
 * visible to read as a sequence even before they are reachable.
 *
 * Not a `SegmentedStrip`, which is for how a page shows what it holds. The two
 * sit one above the other, and drawn alike they read as one level. */
export function PageTabs<T extends string>({
  items,
  value,
  onChange,
  disabled,
  children,
}: {
  items: readonly { id: T; label: string }[]
  value: T
  onChange: (id: T) => void
  disabled?: ReadonlySet<T>
  /** What applies to every one of the pages, at the far end of the row. */
  children?: ReactNode
}) {
  const line = useId()
  return (
    <div className="flex min-h-11 flex-wrap items-end gap-x-6 border-b border-hairline">
      {items.map((item) => (
        <button
          key={item.id}
          onClick={() => onChange(item.id)}
          disabled={disabled?.has(item.id)}
          aria-current={item.id === value}
          className={`relative pt-1 pb-2.5 text-subhead transition-colors ${
            item.id === value ? 'text-ink' : 'text-muted enabled:hover:text-ink disabled:text-faint'
          }`}
        >
          {item.label}
          {item.id === value && (
            <motion.span
              layoutId={line}
              transition={SETTLE_FAST}
              className="absolute inset-x-0 -bottom-px h-0.5 bg-accent"
            />
          )}
        </button>
      ))}
      {children && <div className="ml-auto pb-2">{children}</div>}
    </div>
  )
}
