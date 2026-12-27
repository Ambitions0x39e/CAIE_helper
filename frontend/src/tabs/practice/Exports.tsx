import { useEffect, useState } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import { gradedAs } from '../../lib/sittings'
import type { ExportRecord } from '../../lib/types'
import { useSittings } from '../../lib/useSittings'
import { openSitting } from '../../sitting/host'
import { Button } from '../../ui/Button'
import { notify } from '../../ui/Toast'
import { abort, begin, why } from '../mark/run'

const when = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })

/** Pick the worked PDF, start grading it, and land on 批改's results — from
 * there the flow is a whole paper's. It is recorded as a new sitting unless one
 * is named; `only` keeps it to those questions, `"<paper_id>:<question>"`. */
export async function handBack(
  record: ExportRecord,
  navigate?: (intent: Intent) => void,
  { sittingId, only }: { sittingId?: string; only?: string[] } = {},
): Promise<void> {
  try {
    const a = await api()
    const path = await a.pick_pdf()
    if (!path) return
    begin(only?.length ?? record.question_count, record.kind)
    let started = false
    try {
      const r = await a.start_handback(record.export_id, path, sittingId ?? null, only)
      started = r.success
      if (!started) notify('bad', r.error ?? '无法开始批改')
    } finally {
      if (!started) abort()
    }
    if (started) navigate?.({ tab: 'mark', view: 'results' })
  } catch (err) {
    notify('bad', `无法开始批改：${why(err)}`)
  }
}

export async function saveBlank(exportId: string): Promise<void> {
  try {
    const r = await (await api()).save_export_blank(exportId)
    if (r.cancelled) return
    notify(r.success ? 'ok' : 'bad', r.success ? `已保存 → ${r.path}` : (r.error ?? '保存失败'))
  } catch (err) {
    notify('bad', `保存失败：${why(err)}`)
  }
}

export async function exportAnswers(exportId: string): Promise<void> {
  try {
    const r = await (await api()).export_answers(exportId)
    if (r.cancelled) return
    if (!r.success) {
      notify('bad', r.error ?? '导出失败')
      return
    }
    const warned = r.warnings ?? []
    notify(
      warned.length ? 'warn' : 'ok',
      warned.length ? `已导出 → ${r.path}；${warned.join('；')}` : `已导出 → ${r.path}`,
    )
  } catch (err) {
    notify('bad', `导出失败：${why(err)}`)
  }
}

export function Exports({ navigate }: { navigate?: (intent: Intent) => void }) {
  const [records, setRecords] = useState<ExportRecord[] | null>(null)
  /** Why they could not be read; '' when they could. */
  const [unread, setUnread] = useState('')
  const [mailReady, setMailReady] = useState(false)
  const sittings = useSittings()

  useEffect(() => {
    api()
      .then((a) => a.exports())
      .then((list) => {
        setRecords(list)
        setUnread('')
      })
      .catch((err) => setUnread(`读不了导出记录：${why(err)}`))
    api()
      .then((a) => a.mail_ready())
      .then(setMailReady)
      .catch(() => setMailReady(false))
  }, [])

  const sendToGoodNotes = async (id: string) => {
    const r = await (await api()).send_export_to_goodnotes(id)
    notify(r.success ? 'ok' : 'bad', r.success ? `已发送 ${id}` : (r.error ?? '发送失败'))
  }

  if (unread) {
    return <div className="text-caption text-bad">{unread}</div>
  }
  if (records === null) {
    return <div className="text-caption text-muted">读取中…</div>
  }
  if (records.length === 0) {
    return <div className="text-caption text-muted">还没有导出记录。</div>
  }

  return (
    <div className="border-t border-hairline pt-3">
      {records.map((r) => {
        const graded = gradedAs(sittings ?? [], r.export_id)
        return (
          <div
            key={r.export_id}
            className="group flex items-center gap-3 rounded-ui px-2 py-1.5 hover:bg-raised"
          >
            <button
              onClick={(e) =>
                graded &&
                openSitting(graded.sitting_id, e.currentTarget.getBoundingClientRect())
              }
              disabled={!graded}
              className="flex min-w-0 flex-1 items-center gap-3 text-left tabular-nums"
            >
              <span className="min-w-0 truncate">{r.title}</span>
              <span className="shrink-0 text-caption text-muted">
                {when(r.created_at)} · {r.question_count} 题
                {sittings && ` · ${graded ? '已批改' : '未交回'}`}
              </span>
            </button>
            <div className="flex shrink-0 gap-2 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
              <Button onClick={() => saveBlank(r.export_id)}>保存空白卷</Button>
              {mailReady && (
                <Button onClick={() => sendToGoodNotes(r.export_id)}>发送到 GoodNotes</Button>
              )}
              <Button onClick={() => exportAnswers(r.export_id)} disabled={!graded}>
                导出答案
              </Button>
            </div>
            <Button tone="accent" onClick={() => handBack(r, navigate)} className="shrink-0">
              交回批改
            </Button>
          </div>
        )
      })}
    </div>
  )
}
