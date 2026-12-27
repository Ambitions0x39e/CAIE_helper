import { Ellipsis } from 'lucide-react'
import { useRef, useState } from 'react'

export interface MenuItem {
  label: string
  danger?: boolean
  /** `from` is the menu's button, for an action that opens a panel out of it. */
  run: (from: DOMRect) => void
}

/** The `···` button and the actions behind it. */
export function Menu({ items }: { items: readonly MenuItem[] }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  /** The items unmount with the focus on one of them. */
  const close = () => {
    trigger.current?.focus()
    setOpen(false)
  }

  return (
    <div
      className="relative"
      // The focus is on an item from the moment the menu opens, so a click
      // elsewhere and tabbing on both end here.
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
      // A press inside leaves the focus where it is. WebKit gives a pressed
      // button none, and the menu would be gone before the click arrived.
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (!open || e.key !== 'Escape') return
        e.stopPropagation()
        close()
      }}
    >
      <button
        ref={trigger}
        onClick={() => setOpen(!open)}
        aria-label="更多"
        title="更多"
        aria-expanded={open}
        className="flex size-8 items-center justify-center rounded-ui text-muted
                   transition-colors hover:bg-raised hover:text-ink"
        style={{ transitionDuration: 'var(--dur-fast)' }}
      >
        <Ellipsis className="size-4" aria-hidden />
      </button>
      {open && (
        <div
          className="absolute top-full right-0 z-20 mt-1 max-h-[60vh] min-w-28 overflow-y-auto
                     rounded-ui border border-hairline bg-panel"
          style={{ boxShadow: 'var(--shadow-popover)' }}
        >
          {items.map((item, i) => (
            <button
              key={item.label}
              autoFocus={i === 0}
              onClick={(e) => {
                const from = trigger.current ?? e.currentTarget
                close()
                item.run(from.getBoundingClientRect())
              }}
              className={`block w-full px-3 py-1.5 text-left text-body whitespace-nowrap
                          tabular-nums hover:bg-accent/10 ${item.danger ? 'text-bad' : 'text-ink'}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
