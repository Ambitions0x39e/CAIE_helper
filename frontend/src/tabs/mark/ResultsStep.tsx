import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import { reloadSittings } from '../../lib/useSittings'
import { openSitting } from '../../sitting/host'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Metric } from '../../ui/Metric'
import { TextInput } from '../../ui/TextInput'
import { notify } from '../../ui/Toast'
import {
  CELL_H,
  GRID_COLS,
  compareResultKeys,
  paperOf,
  questionOf,
  resultKey,
  scoreTone,
} from './cells'
import { ErrorSelect, Marks, TopicSelect } from './Marking'
import { type Run, getSnapshot, patch, recorded, retry, why } from './run'
import { failedKeys } from './state'
import { type QuestionResult, UNCLASSIFIED } from './types'

export function ResultsStep({ run }: { run: Run }) {
  const { queue, results, grading, progress, paperId, scores, topicPicks, errorPicks } = run
  const whole = run.kind === 'paper'
  const [open, setOpen] = useState<string | null>(null)

  // A whole paper's topics follow the paper id typed below. A list that is
  // not there is not stored: grading may still be fetching the syllabus.
  const missing = whole && paperId !== '' && run.topics[paperId] === undefined
  useEffect(() => {
    if (!missing) return
    api()
      .then((a) => a.topics_for(paperId))
      .then((t) => {
        if (t) patch({ topics: { ...getSnapshot().topics, [paperId]: t } })
      })
      .catch(() => undefined)
  }, [paperId, missing, grading])

  /** A hand-back's questions each pick from their own paper's list. Null when
   * a paper has none — no syllabus, or a component it does not map. */
  const topicsOf = (paper: string) => run.topics[whole ? paperId : paper] ?? null

  const keyOf = (r: QuestionResult) => resultKey(r.paper_id, r.question)
  const topicOf = (r: QuestionResult) =>
    keyOf(r) in topicPicks ? topicPicks[keyOf(r)] : r.topic
  const errorOf = (r: QuestionResult) =>
    keyOf(r) in errorPicks ? errorPicks[keyOf(r)] : r.error_type
  const topicName = (r: QuestionResult) => {
    const id = topicOf(r)
    return id ? (topicsOf(r.paper_id)?.[id] ?? id) : UNCLASSIFIED
  }

  const byId = useMemo(
    () => new Map(results.map((r) => [keyOf(r), r])),
    [results],
  )

  /** The override wins wherever it parses — the same rule summarise_scores
   * applies on the Python side, so the number shown here is the number
   * recorded. A blank or unparseable box falls back to the model's mark. */
  const scoreOf = (r: QuestionResult) => {
    const raw = scores[keyOf(r)]
    const n = raw === undefined || raw === '' ? Number.NaN : Number(raw)
    return Number.isFinite(n) ? n : r.total
  }

  const score = results.reduce((s, r) => s + scoreOf(r), 0)
  const max = results.reduce((s, r) => s + r.max, 0)

  const confirm = async () => {
    const numeric: Record<string, number> = {}
    for (const [k, v] of Object.entries(scores)) {
      const n = Number(v)
      if (v !== '' && Number.isFinite(n)) numeric[k] = n
    }
    patch({ confirming: true })
    try {
      const r = await (await api()).confirm_results(paperId, numeric, topicPicks, errorPicks)
      if (r.success) {
        recorded(r.sitting_id)
        notify('ok', '分数已记录')
        if (r.sitting_id) openSitting(r.sitting_id)
      } else {
        notify('bad', `记录失败：${r.error ?? ''}`)
      }
    } catch (err) {
      notify('bad', `记录失败：${why(err)}`)
    } finally {
      // A failed confirm can still have written the sitting.
      void reloadSittings()
      patch({ confirming: false })
    }
  }

  // Laid out from what was *sent* to grade, not from what has come back: the
  // first frame of a run has no results at all, and a grid built from those
  // would be an empty page until the first question lands.
  const order = (queue.length > 0 ? [...queue] : results.map(keyOf)).sort(compareResultKeys)
  if (order.length === 0) {
    return <div className="text-caption text-muted">还没有批改结果。</div>
  }

  const maxOf = (k: string) => byId.get(k)?.max ?? run.max[k] ?? 0
  const papers = [...new Set(order.map(paperOf))]

  const detail = open === null ? null : (byId.get(open) ?? null)
  const detailTopics = detail && topicsOf(detail.paper_id)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Metric
          score={score}
          max={max}
          note={`${results.length}/${order.length} 题`}
        />
        {!grading && (
          <div className="ml-auto flex items-center gap-2">
            {failedKeys(run).length > 0 && <Button onClick={retry}>重批失败的题</Button>}
            {whole && (
              <TextInput
                value={paperId}
                onChange={(v) => patch({ paperId: v })}
                placeholder="卷号"
                className="w-48"
              />
            )}
            <Button tone="accent" onClick={confirm} disabled={run.confirming || (whole && !paperId)}>
              记录分数
            </Button>
          </div>
        )}
      </div>

      {grading && progress && (
        <div className="space-y-1">
          <div className="text-caption tabular-nums text-muted">
            {progress.fetching
              ? `正在获取 ${progress.fetching} 的 syllabus…`
              : `正在批改 ${progress.done}/${progress.total}`}
          </div>
          <div className="h-1 overflow-hidden rounded bg-hairline">
            <div
              className="h-full bg-accent"
              style={{
                width: `${(progress.done / Math.max(progress.total, 1)) * 100}%`,
                transition: 'width var(--dur-base) var(--ease-ui)',
              }}
            />
          </div>
        </div>
      )}

      {papers.map((paper) => (
        <div key={paper} className="space-y-2">
          {!whole && <div className="text-subhead font-semibold tabular-nums">{paper}</div>}
          <div className="grid gap-x-5" style={{ gridTemplateColumns: GRID_COLS }}>
            {order
              .filter((k) => paperOf(k) === paper)
              .map((k) => {
                const r = byId.get(k)
                const got = r ? scoreOf(r) : null
                // A cell with no mark on it means one of two things, and only the run
                // being over tells them apart: still queued, or the question failed.
                const value = r ? `${got}/${maxOf(k)}` : grading ? '—' : '失败'
                return (
                  <button
                    key={k}
                    onClick={() => r && setOpen(k)}
                    disabled={!r}
                    className={`flex ${CELL_H} min-w-0 flex-col items-start border-t border-hairline pt-2
                                text-left transition-colors enabled:hover:border-accent`}
                  >
                    <span className="text-caption text-muted">{questionOf(k)}</span>
                    <span
                      className={`text-section font-medium tabular-nums ${
                        r || grading ? scoreTone(got, maxOf(k)) : 'text-bad'
                      }`}
                    >
                      {value}
                    </span>
                    {r && topicsOf(r.paper_id) && got !== null && got < r.max && (
                      <span className="max-w-full truncate text-caption text-faint">
                        {topicName(r)}
                      </span>
                    )}
                  </button>
                )
              })}
          </div>
        </div>
      ))}

      <Dialog
        open={detail !== null}
        title={detail ? `${detail.question} · ${scoreOf(detail)}/${detail.max}` : ''}
        onClose={() => setOpen(null)}
      >
        {detail && (
          <div className="space-y-3">
            <Marks marks={detail.marks} comment={detail.comment} />

            <label className="flex items-center gap-2 text-caption text-muted">
              改分
              <TextInput
                value={scores[keyOf(detail)] ?? ''}
                placeholder={String(detail.total)}
                onChange={(v) => patch({ scores: { ...scores, [keyOf(detail)]: v } })}
                inputMode="decimal"
                className="w-20"
              />
            </label>

            {detailTopics && (
              <TopicSelect
                topics={detailTopics}
                value={topicOf(detail)}
                onChange={(topic) =>
                  patch({ topicPicks: { ...topicPicks, [keyOf(detail)]: topic } })
                }
              />
            )}

            {scoreOf(detail) < detail.max && (
              <ErrorSelect
                value={errorOf(detail)}
                onChange={(error) =>
                  patch({ errorPicks: { ...errorPicks, [keyOf(detail)]: error } })
                }
              />
            )}
          </div>
        )}
      </Dialog>
    </div>
  )
}
