import { motion } from 'motion/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SETTLE } from './motion'

/** The element in App's layout that overlays are portalled into. It is a
 * sibling of the scrolling content and pinned to the viewport region, which is
 * what lets a panel cover the whole content area instead of being appended to
 * the bottom of a list that may be metres long. */
export const OVERLAY_ROOT = 'overlay-root'

/** The panel is already laid out at full size; only the window onto it moves.
 * Matching the card's own corner is what makes the first frame read as the
 * card rather than as a new surface appearing on top of it. */
const CORNER = 7

/** Must outlast the spring, or the panel is yanked off the screen partway
 * through shrinking. */
const TEARDOWN_MS = 460

/** `clip-path` insets that show only `rect` of the host.
 *
 * Both ends must have identical structure — same function, same count of
 * lengths, same units — or there is nothing to interpolate between and the
 * clip snaps instead of growing. */
function clipTo(rect: DOMRect, host: DOMRect): string {
  const top = Math.max(0, rect.top - host.top)
  const left = Math.max(0, rect.left - host.left)
  const bottom = Math.max(0, host.bottom - rect.bottom)
  const right = Math.max(0, host.right - rect.right)
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${CORNER}px)`
}

const OPEN_CLIP = `inset(0px 0px 0px 0px round 0px)`

/** A panel covering the whole content area, growing out of the thing that
 * opened it.
 *
 * Rendered through a portal rather than in place: the caller is inside the
 * scroller, and an overlay declared there would scroll away with the rows
 * behind it. `AnimatePresence` cannot drive that portal — `isValidElement` is
 * false for one, so it drops the child and nothing renders — so the exit is
 * held here instead: the panel stays mounted until it has finished shrinking
 * back into the rectangle it came out of.
 */
export function Overlay({
  open,
  origin,
  onClose,
  children,
}: {
  open: boolean
  /** Where it grows from — the bounding rect of the element that was clicked.
   * Every caller sets it in the same handler that opens the panel; without one
   * the panel fades in at full size instead of growing. */
  origin?: DOMRect | null
  onClose: () => void
  children: ReactNode
}) {
  /** Stays true through the close so the panel is still there to shrink. */
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)

  // Torn down on a clock rather than on the animation's completion callback.
  // The panel is opaque and covers the whole content area, so a frame loop
  // that never reports back — a throttled tab, a window that is not
  // compositing — would leave an invisible sheet swallowing every click.
  // A timer ends it whether or not the animation ever ran.
  useEffect(() => {
    if (open) return
    const timer = setTimeout(() => setMounted(false), TEARDOWN_MS)
    return () => clearTimeout(timer)
  }, [open])

  const panel = useRef<HTMLDivElement>(null)

  // Esc reaches a panel only while the focus is inside it. Panels stack, and
  // the button that opened this one is in the panel underneath.
  useEffect(() => {
    if (!open) return
    const opener = document.activeElement
    const mine = panel.current
    mine?.focus({ preventScroll: true })
    return () => {
      const inside = mine?.contains(document.activeElement)
      if (inside && opener instanceof HTMLElement) opener.focus({ preventScroll: true })
    }
  }, [open])

  const host = typeof document === 'undefined' ? null : document.getElementById(OVERLAY_ROOT)
  if (!host || !mounted) return null

  // `origin` outlives the close — the caller sets it when the panel opens and
  // leaves it there — so the same rectangle drives both directions and the
  // panel shrinks back into the thing it came out of.
  const bounds = host.getBoundingClientRect()
  const closed = clipTo(origin ?? bounds, bounds)

  return createPortal(
    <motion.div
      ref={panel}
      className="pointer-events-auto absolute inset-0 overflow-y-auto bg-page px-7 py-6"
      initial={{ clipPath: closed, opacity: 0 }}
      animate={
        open ? { clipPath: OPEN_CLIP, opacity: 1 } : { clipPath: closed, opacity: 0 }
      }
      transition={SETTLE}
      // A dropdown open in the panel takes the key first and marks it handled.
      onKeyDown={(e) => e.key === 'Escape' && !e.defaultPrevented && onClose()}
      tabIndex={-1}
      // No focus ring: it would frame the whole content area.
      style={{ boxShadow: 'none' }}
    >
      {children}
    </motion.div>,
    host,
  )
}
