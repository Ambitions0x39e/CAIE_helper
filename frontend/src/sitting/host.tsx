import { useEffect, useState } from 'react'
import type { Intent } from '../lib/commands'
import { Overlay } from '../ui/Overlay'
import { ScoreForm } from './ScoreForm'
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

interface FormRequest {
  paperId: string
  opened: number
  /** Kept once closed, so the form is there for its dialog to close. */
  open: boolean
}

let deliverForm: ((request: FormRequest) => void) | null = null

/** Show the score form, on a paper if one is named. */
export function openScoreForm(paperId = ''): void {
  deliverForm?.({ paperId, opened: ++opened, open: true })
}

/** Mounted once, at the app root. */
export function SittingHost({ navigate }: { navigate: (intent: Intent) => void }) {
  const [form, setForm] = useState<FormRequest | null>(null)
  const [request, setRequest] = useState<Request | null>(null)
  /** Held past `request` going null so the sitting is still there while the
   * panel shrinks back. */
  const [shown, setShown] = useState(request)
  if (request && request !== shown) setShown(request)

  useEffect(() => {
    deliver = setRequest
    // The menu bar can ask while the form is up; what is typed in it stays.
    deliverForm = (next) => setForm((f) => (f?.open ? f : next))
    return () => {
      deliver = null
      deliverForm = null
    }
  }, [])

  /** Only the opening that asks: a save can finish after its form has been
   * dismissed and another opened. */
  const closeForm = (opened: number) =>
    setForm((f) => (f?.opened === opened ? { ...f, open: false } : f))

  return (
    <>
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
      {form && (
        <ScoreForm
          key={form.opened}
          open={form.open}
          paperId={form.paperId}
          onClose={() => closeForm(form.opened)}
        />
      )}
    </>
  )
}
