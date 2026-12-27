import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { api } from '../lib/bridge'
import { lastTotal, localDay } from '../lib/sittings'
import { reloadSittings, useSittings } from '../lib/useSittings'
import { why } from '../tabs/mark/run'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { notify } from '../ui/Toast'

/** A whole paper's score, typed in. Mounted afresh for every opening. */
export function ScoreForm({
  open,
  paperId,
  onClose,
}: {
  open: boolean
  /** The paper it is for; empty when that is still to be typed. */
  paperId: string
  onClose: () => void
}) {
  const [paper, setPaper] = useState(paperId)
  const [raw, setRaw] = useState('')
  /** Null until typed in: the full marks then follow the paper. */
  const [typedTotal, setTypedTotal] = useState<string | null>(null)
  const [day, setDay] = useState(() => localDay(new Date().toISOString()))
  const [library, setLibrary] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const first = useRef<HTMLInputElement>(null)
  const listId = useId()
  const sittings = useSittings()

  // As the Python side tidies it, or a paper typed in capitals finds nothing.
  const tidied = paper.trim().toLowerCase()
  const total = typedTotal ?? String(lastTotal(sittings ?? [], tidied) ?? '')

  useEffect(() => {
    api()
      .then((a) => a.papers())
      .then((papers) => setLibrary(papers.map((p) => p.paper_id)))
      .catch((err) => notify('bad', `读不了卷子：${why(err)}`))
  }, [])

  // showModal() puts the focus on the close button. This runs after it: a
  // child's effects come before its parent's.
  useEffect(() => {
    if (open) first.current?.focus()
  }, [open])

  /** Said in the form, or in a toast once that has been dismissed. */
  const fail = (text: string) => {
    if (first.current?.closest('dialog')?.open) setError(text)
    else notify('bad', text)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    // Compared as text: a cleared box, or a year still being typed.
    if (day < '2000') {
      setError('日期不对')
      return
    }
    setSaving(true)
    setError('')
    try {
      const r = await (await api()).record_score(tidied, Number(raw), Number(total), day)
      if (r.success) {
        notify('ok', `已记录 ${tidied}`)
        onClose()
        void reloadSittings()
      } else {
        fail(r.error ?? '保存失败')
      }
    } catch (err) {
      fail(`保存失败：${why(err)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} title="记分" onClose={onClose}>
      <form onSubmit={submit} className="w-80 space-y-3">
        <Field
          label="卷号"
          ref={paperId ? undefined : first}
          list={listId}
          placeholder="9702_s25_qp_21"
          value={paper}
          onChange={(e) => setPaper(e.target.value)}
        />
        <datalist id={listId}>
          {library.map((id) => (
            <option key={id} value={id} />
          ))}
        </datalist>
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="得分"
            ref={paperId ? first : undefined}
            inputMode="decimal"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
          />
          <Field
            label="满分"
            inputMode="decimal"
            value={total}
            onChange={(e) => setTypedTotal(e.target.value)}
          />
        </div>
        <Field
          label="日期"
          type="date"
          // Holds the year to four digits; without a maximum it takes six.
          max="9999-12-31"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
        <div className="flex items-center justify-end gap-3">
          <span role="alert" className="min-w-0 flex-1 text-caption text-bad">
            {error}
          </span>
          <Button
            type="submit"
            tone="accent"
            disabled={saving || !tidied || !raw.trim() || !total.trim()}
            className="shrink-0"
          >
            提交
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
