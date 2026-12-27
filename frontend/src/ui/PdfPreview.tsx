import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { api } from '../lib/bridge'
import type { PdfKind } from '../lib/types'
import { BackButton } from './BackButton'
import { Overlay } from './Overlay'
import { SegmentedStrip } from './SegmentedStrip'
import { notify } from './Toast'

const KINDS = [
  { id: 'qp', label: 'QP' },
  { id: 'ms', label: 'MS' },
] as const

/** A paper's own PDFs, or the one handed in for a sitting. */
type Shown = PdfKind | 'answer'

const LABELS: Record<Shown, string> = { qp: 'QP', ms: 'MS', answer: '答卷' }

interface Request {
  /** The paper's id; for an answer, the sitting's. */
  id: string
  title: string
  kind: Shown
  origin: DOMRect | null
}

/** Set by the one mounted host. Module level for the same reason as `notify`:
 * the palette at the app root and a button deep in a tab open the same panel. */
let deliver: ((request: Request | null) => void) | null = null

export function openPreview(paperId: string, kind: PdfKind, origin: DOMRect | null = null): void {
  deliver?.({ id: paperId, title: paperId, kind, origin })
}

export function openAnswer(
  sittingId: string,
  title: string,
  origin: DOMRect | null = null,
): void {
  deliver?.({ id: sittingId, title, kind: 'answer', origin })
}

export function closePreview(): void {
  deliver?.(null)
}

async function openInSystem(id: string, kind: Shown): Promise<void> {
  try {
    const r = await (await api()).open_pdf(id, kind)
    if (!r.success) notify('bad', r.error ?? '打开失败')
  } catch (err) {
    notify('bad', String(err instanceof Error ? err.message : err))
  }
}

function blobUrl(base64: string): string {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
}

/** Mounted once, at the app root. */
export function PdfPreviewHost() {
  const [request, setRequest] = useState<Request | null>(null)
  /** Held past `request` going null so the PDF is still there while the panel
   * shrinks back. */
  const [shown, setShown] = useState(request)
  if (request && request !== shown) setShown(request)

  useEffect(() => {
    deliver = setRequest
    return () => {
      deliver = null
    }
  }, [])

  const close = () => setRequest(null)

  return (
    <Overlay open={request !== null} origin={shown?.origin} onClose={close}>
      {shown && (
        <Preview
          key={shown.id}
          id={shown.id}
          title={shown.title}
          kind={shown.kind}
          onKind={(kind) => setRequest({ ...shown, kind })}
          onClose={close}
        />
      )}
    </Overlay>
  )
}

function Preview({
  id,
  title,
  kind,
  onKind,
  onClose,
}: {
  id: string
  title: string
  kind: Shown
  onKind: (kind: PdfKind) => void
  onClose: () => void
}) {
  const [docs, setDocs] = useState<Partial<Record<Shown, string>>>({})
  const [kinds, setKinds] = useState<PdfKind[]>([])
  const urls = useRef<string[]>([])

  useEffect(() => {
    if (docs[kind]) return
    let live = true
    void (async () => {
      try {
        const a = await api()
        const r =
          kind === 'answer'
            ? { ...(await a.answer_pdf(id)), kinds: [] }
            : await a.paper_pdf(id, kind)
        if (!live) return
        if (!r.success) throw new Error(r.error ?? '打开失败')
        const url = blobUrl(r.data)
        urls.current.push(url)
        setKinds(r.kinds)
        setDocs((d) => ({ ...d, [kind]: url }))
      } catch (err) {
        if (!live) return
        notify('bad', String(err instanceof Error ? err.message : err))
        onClose()
      }
    })()
    return () => {
      live = false
    }
    // Only the id and the kind can ask for a file; `docs` changing is the
    // answer arriving, and onClose is a new closure on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, kind])

  useEffect(
    () => () => {
      urls.current.forEach((url) => URL.revokeObjectURL(url))
      urls.current = []
    },
    [],
  )

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex items-center gap-3">
        <BackButton onClick={onClose} />
        <span className="text-section font-bold tabular-nums">{title}</span>
        <div className="ml-auto flex items-center gap-3">
          {kind !== 'answer' && kinds.length > 1 && (
            <SegmentedStrip items={KINDS} value={kind} onChange={onKind} />
          )}
          <button
            onClick={() => void openInSystem(id, kind)}
            aria-label="用系统默认程序打开"
            title="用系统默认程序打开"
            className="flex size-7 shrink-0 items-center justify-center rounded-ui text-muted
                       transition-colors hover:bg-raised hover:text-ink"
            style={{ transitionDuration: 'var(--dur-fast)' }}
          >
            <ExternalLink className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      {/* Both stay loaded once opened, so going from QP to MS and back returns
          to the page that was being read. */}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-ui border border-hairline">
        {(Object.keys(docs) as Shown[]).map((k) => (
          <iframe
            key={k}
            title={`${title} ${LABELS[k]}`}
            src={docs[k]}
            className={`absolute inset-0 size-full ${k === kind ? '' : 'invisible'}`}
          />
        ))}
      </div>
    </div>
  )
}
