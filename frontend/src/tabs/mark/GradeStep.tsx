import { useMemo, useState } from 'react'
import { Button } from '../../ui/Button'
import { LINE_ACTION } from '../../ui/row'
import { GRID_COLS, compareQuestionIds } from './cells'
import type { Analysis } from './types'

export function GradeStep({
  analysis,
  rest,
  busy,
  onStart,
}: {
  analysis: Analysis
  /** The questions the sitting being finished still lacks. */
  rest?: string[]
  busy: boolean
  onStart: (questionIds: string[]) => void
}) {
  const questionIds = useMemo(
    () => Object.keys(analysis.questions ?? {}).sort(compareQuestionIds),
    [analysis],
  )
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(rest?.length ? questionIds.filter((q) => rest.includes(q)) : questionIds),
  )

  const toggle = (q: string) => {
    const next = new Set(picked)
    if (!next.delete(q)) next.add(q)
    setPicked(next)
  }

  const matched = new Set(analysis.matched ?? [])
  const matchedCount = questionIds.filter((q) => matched.has(q)).length

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
          <span className="text-section font-medium">{analysis.paper_id}</span>
          <span className="text-caption text-muted">
            {questionIds.length} 题，满分 {analysis.total_marks}，已定位 {matchedCount}/
            {questionIds.length}
            {analysis.total_pages ? `，答卷 ${analysis.total_pages} 页` : ''}
          </span>
        </div>
        <div className="ml-auto flex items-center gap-1 text-muted">
          <button onClick={() => setPicked(new Set(questionIds))} className={LINE_ACTION}>
            全选
          </button>
          <button onClick={() => setPicked(new Set())} className={LINE_ACTION}>
            清空
          </button>
          <Button
            tone="accent"
            onClick={() => onStart(questionIds.filter((q) => picked.has(q)))}
            disabled={busy || picked.size === 0}
            className="ml-2"
          >
            开始批改
          </Button>
        </div>
      </div>

      <div
        className="grid gap-x-5 gap-y-2.5 border-t border-hairline pt-5"
        style={{ gridTemplateColumns: GRID_COLS }}
      >
        {questionIds.map((q) => (
          <label key={q} className="flex items-baseline gap-1.5 whitespace-nowrap tabular-nums">
            <input
              type="checkbox"
              checked={picked.has(q)}
              onChange={() => toggle(q)}
              disabled={busy}
            />
            <span>{q}</span>
            <span className="text-caption text-muted">
              {analysis.questions?.[q]?.max_marks} 分
            </span>
            {!matched.has(q) && <span className="text-caption text-warn">整页</span>}
          </label>
        ))}
      </div>
    </div>
  )
}
