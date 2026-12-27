import { useMemo } from 'react'
import { api } from '../../lib/bridge'
import { reloadSittings } from '../../lib/useSittings'
import { openSitting } from '../../sitting/host'
import { Button } from '../../ui/Button'
import { Metric } from '../../ui/Metric'
import { TextInput } from '../../ui/TextInput'
import { notify } from '../../ui/Toast'
import { compareQuestionIds } from './cells'
import { isValidManual } from './mcq'
import { type Run, patch, patchMcq, recorded, why } from './run'
import { activeTarget } from './state'
import type { Analysis } from './types'

export function McqStep({ analysis, run }: { analysis: Analysis; run: Run }) {
  const questionIds = useMemo(
    () => Object.keys(analysis.questions ?? {}).sort(compareQuestionIds),
    [analysis],
  )

  const { busy, detected, undetected, answerKey, manual, scored, paperId } = run.mcq
  const qpPath = run.mcq.qpPath || (analysis.answer_path ?? '')

  const pick = async () => {
    const p = await (await api()).pick_pdf()
    if (p) patchMcq({ qpPath: p })
  }

  const detect = async () => {
    patchMcq({ busy: true, scored: null })
    notify('warn', '正在识别答案…')
    const name = qpPath.split(/[\\/]/).pop() ?? ''
    try {
      const r = await (await api()).start_mcq_detection(qpPath, name)
      if (r.success) return
      notify('bad', `识别失败：${r.error ?? ''}`)
    } catch (err) {
      notify('bad', `识别失败：${why(err)}`)
    }
    patchMcq({ busy: false })
  }

  const score = async () => {
    try {
      const r = await (await api()).score_mcq(manual)
      if (r.success) patchMcq({ scored: r })
      else notify('bad', `打分失败：${r.error ?? ''}`)
    } catch (err) {
      notify('bad', `打分失败：${why(err)}`)
    }
  }

  const confirm = async () => {
    patch({ confirming: true })
    try {
      const sittingId = activeTarget(run)?.sittingId ?? null
      const r = await (await api()).confirm_mcq(paperId, manual, sittingId)
      notify(r.success ? 'ok' : 'bad', r.success ? '分数已记录' : `记录失败：${r.error ?? ''}`)
      if (r.success) {
        recorded(r.sitting_id)
        if (r.sitting_id) openSitting(r.sitting_id)
      }
    } catch (err) {
      notify('bad', `记录失败：${why(err)}`)
    } finally {
      // A failed confirm can still have written the sitting.
      void reloadSittings()
      patch({ confirming: false })
    }
  }

  /** What each question will actually be scored on. */
  const effective = (q: string) =>
    isValidManual(manual[q] ?? '') ? manual[q] : (detected[q] ?? '')

  const hasDetection = Object.keys(detected).length > 0 || undetected.length > 0

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={pick}>选择批注过的 QP</Button>
        <span className="min-w-0 flex-1 truncate text-caption text-muted">
          {qpPath ? (qpPath.split(/[\\/]/).pop() ?? '') : '未选择文件'}
        </span>
        <Button tone={hasDetection ? 'neutral' : 'accent'} onClick={detect} disabled={busy || !qpPath}>
          识别答案
        </Button>
      </div>

      {hasDetection && (
        <>
          <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-5">
            {scored && (
              <Metric
                score={scored.score}
                max={scored.total}
                note={`已识别 ${Object.keys(detected).length}`}
              />
            )}
            <div className="ml-auto flex items-center gap-2">
              <Button tone={scored ? 'neutral' : 'accent'} onClick={score}>
                打分
              </Button>
              <TextInput
                value={paperId}
                onChange={(v) => patchMcq({ paperId: v })}
                placeholder="卷号"
                className="w-44"
              />
              <Button
                tone={scored ? 'accent' : 'neutral'}
                onClick={confirm}
                disabled={run.confirming || !paperId || !scored}
              >
                记录分数
              </Button>
            </div>
          </div>

          <div
            className="grid gap-x-5"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(7.5rem, 1fr))' }}
          >
            {questionIds.map((q) => {
              const mine = effective(q)
              const right = scored?.per_question[q]
              return (
                <div
                  key={q}
                  className="flex h-10 items-center gap-1.5 border-t border-hairline"
                >
                  <span className="w-8 shrink-0 text-caption tabular-nums text-muted">{q}</span>
                  <input
                    value={manual[q] ?? ''}
                    placeholder={detected[q] ?? '—'}
                    maxLength={1}
                    onChange={(e) =>
                      patchMcq({ manual: { ...manual, [q]: e.target.value.toUpperCase() } })
                    }
                    className={`selectable w-8 rounded border border-hairline bg-transparent px-1 py-0.5
                                text-center text-body uppercase ${mine ? 'text-ink' : 'text-faint'}`}
                  />
                  {scored && (
                    <span
                      className={`ml-auto text-caption tabular-nums ${
                        right ? 'text-faint' : 'font-semibold text-bad'
                      }`}
                      title={right ? '' : `正确答案 ${answerKey[q]}`}
                    >
                      {right ? '✓' : answerKey[q]}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
