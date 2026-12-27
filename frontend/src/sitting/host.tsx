import { useEffect, useState } from 'react'
import type { Intent } from '../lib/commands'
import { Overlay } from '../ui/Overlay'
import { SittingPanel } from './SittingPanel'

interface Request {
  id: string
  origin: DOMRect | null
  /** Tells two openings of one sitting apart, so the second reads it afresh. */
  opened: number
}

/** Set by the one mounted host, as `openPreview`'s is: a results page, a list
 * row and the panel itself all open the same one. */
let deliver: ((request: Request | null) => void) | null = null
let opened = 0

export function openSitting(id: string, origin: DOMRect | null = null): void {
  deliver?.({ id, origin, opened: ++opened })
}

export function closeSitting(): void {
  deliver?.(null)
}

/** Mounted once, at the app root. */
export function SittingHost({ navigate }: { navigate: (intent: Intent) => void }) {
  const [request, setRequest] = useState<Request | null>(null)
  /** Held past `request` going null so the sitting is still there while the
   * panel shrinks back. */
  const [shown, setShown] = useState(request)
  if (request && request !== shown) setShown(request)

  useEffect(() => {
    deliver = setRequest
    return () => {
      deliver = null
    }
  }, [])

  return (
    <Overlay open={request !== null} origin={shown?.origin} onClose={closeSitting}>
      {shown && (
        <SittingPanel
          key={shown.opened}
          id={shown.id}
          navigate={navigate}
          onClose={closeSitting}
        />
      )}
    </Overlay>
  )
}
