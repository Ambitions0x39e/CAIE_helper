import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import { MCQ_JOB, onJobEvent } from '../../lib/jobs'
import { reloadSittings } from '../../lib/useSittings'
import { Button } from '../../ui/Button'
import { Metric } from '../../ui/Metric'
import { TextInput } from '../../ui/TextInput'
import { notify } from '../../ui/Toast'
import { compareQuestionIds } from './cells'
import { isValidManual } from './mcq'
import type { Analysis } from './types'

export function McqStep({ analysis }: { analysis: Analysis }) {
  const questionIds = useMemo(
    () => Object.keys(analysis.questions ?? {}).sort(compareQuestionIds),
    [analysis],
  )

  const [qpPath, setQpPath] = useState(analysis.answer_path ?? '')
  const [busy, setBusy] = useState(false)
  const [detected, setDetected] = useState<Record<string, string>>({})
  const [undetected, setUndetected] = useState<string[]>([])
  const [answerKey, setAnswerKey] = useState<Record<string, string>>({})
  const [manual, setManual] = useState<Record<string, string>>({})
  const [scored, setScored] = useState<{
    score: number
    total: number
    per_question: Record<string, boolean>
  } | null>(null)
  const [paperId, setPaperId] = useState(analysis.paper_id ?? '')

  useEffect(
    () =>
      onJobEvent((e) => {
        if (e.type === 'mcq_progress') notify('warn', `正在识别第 ${e.batch}/${e.total} 页…`)
        else if (e.type === 'mcq_detected') {
          setDetected(e.detected as Record<string, string>)
          setUndetected(e.undetected as string[])
          setAnswerKey(e.answer_key as Record<string, string>)
          if (e.undetected.length > 0) {
            notify(
              'warn',
              `${e.undetected.length} 题没识别出来：${e.undetected.join(', ')}`,
            )
          }
        } else if (e.type === 'error' && e.job === MCQ_JOB) notify('bad', e.message)
        else if (e.type === 'finished' && e.job === MCQ_JOB) setBusy(false)
      }),
    [],
  )

  const pick = async () => {
    const p = await (await api()).pick_pdf()
    if (p) setQpPath(p)
  }

  const detect = async () => {
    setBusy(true)
    setScored(null)
    notify('warn', '正在识别答案…')
    const name = qpPath.split(/[\\/]/).pop() ?? ''
    const r = await (await api()).start_mcq_detection(qpPath, name)
    if (!r.success) {
      notify('bad', `识别失败：${r.error ?? ''}`)
      setBusy(false)
    }
  }

  const score = async () => {
    const r = await (await api()).score_mcq(manual)
    if (r.success) setScored(r as typeof scored)
    else notify('bad', `打分失败：${r.error ?? ''}`)
  }

  const confirm = async () => {
    const r = await (await api()).confirm_mcq(paperId, manual)
    if (r.success) void reloadSittings()
    notify(r.success ? 'ok' : 'bad', r.success ? '分数已记录' : `记录失败：${r.error ?? ''}`)
  }

  /** What each question will actually be scored on. */
  const effective = (q: string) =>
    isValidManual(manual[q] ?? '') ? manual[q] : (detected[q] ?? '')

  const hasDetection = Object.keys(detected).length > 0 || undetected.length > 0

  return (
    <div className="space-y-5">
      <div className="text-section font-semibold">识别与批改</div>

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={pick}>选择批注过的 QP</Button>
        <span className="min-w-0 flex-1 truncate text-caption text-muted">
          {qpPath ? (qpPath.split(/[\\/]/).pop() ?? '') : '未选择文件'}
        </span>
        <Button tone="accent" onClick={detect} disabled={busy || !qpPath}>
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
              <Button onClick={score}>打分</Button>
              <TextInput
                value={paperId}
                onChange={setPaperId}
                placeholder="卷号"
                className="w-44"
              />
              <Button tone="accent" onClick={confirm} disabled={!paperId || !scored}>
                记录分数
              </Button>
            </div>
          </div>

          <div
            className="grid gap-1.5 border-t border-hairline pt-5"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(7.5rem, 1fr))' }}
          >
            {questionIds.map((q) => {
              const mine = effective(q)
              const right = scored?.per_question[q]
              return (
                <div
                  key={q}
                  className={`flex items-center gap-1.5 rounded-ui p-1.5
                    ${right === true ? 'bg-ok/10' : right === false ? 'bg-bad/10' : ''}`}
                >
                  <span className="w-8 shrink-0 text-caption tabular-nums text-muted">{q}</span>
                  <input
                    value={manual[q] ?? ''}
                    placeholder={detected[q] ?? '—'}
                    maxLength={1}
                    onChange={(e) =>
                      setManual({ ...manual, [q]: e.target.value.toUpperCase() })
                    }
                    className={`selectable w-8 rounded border border-hairline bg-raised px-1 py-0.5
                                text-center text-body uppercase ${mine ? 'text-ink' : 'text-faint'}`}
                  />
                  {scored && (
                    <span
                      className={`ml-auto text-caption tabular-nums ${
                        right ? 'text-ok' : 'text-bad'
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
