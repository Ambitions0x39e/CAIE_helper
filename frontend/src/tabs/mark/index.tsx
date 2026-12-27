import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import { PushTrack } from '../../ui/PushTrack'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { notify } from '../../ui/Toast'
import { GradeStep } from './GradeStep'
import { McqStep } from './McqStep'
import { ResultsStep } from './ResultsStep'
import { abort, begin, getSnapshot, patch, patchMcq, subscribe } from './run'
import { SetupStep } from './SetupStep'
import type { Analysis } from './types'

const STEPS = [
  { id: '0', label: '选卷' },
  { id: '1', label: '核对' },
  { id: '2', label: '结果' },
] as const

export function MarkTab({
  intent,
  onConsumed,
}: {
  intent?: Intent | null
  onConsumed?: () => void
}) {
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const run = useSyncExternalStore(subscribe, getSnapshot)
  /** A hand-back is graded without a paper analysed here. */
  const handedBack = run.kind !== 'paper'
  const [step, setStep] = useState(() => (getSnapshot().kind !== 'paper' ? 2 : 0))
  /** How far the flow has actually got. Looking back does not undo progress,
   * so anything past this stays unreachable. */
  const [reached, setReached] = useState(() => (getSnapshot().queue.length > 0 ? 2 : 0))
  const [dir, setDir] = useState(1)

  // The analysis lives on the Python side, so a reload picks it back up
  // instead of paying for another vision-model call.
  useEffect(() => {
    api()
      .then((a) => a.analysis())
      .then((a) => {
        if (a.ready) {
          setAnalysis(a as Analysis)
          // A reloaded page has the analysis but none of the typed ids.
          if (!getSnapshot().paperId) {
            patch({ paperId: a.paper_id as string })
            patchMcq({ paperId: a.paper_id as string })
          }
          setReached((r) => Math.max(r, 1))
        }
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!intent || intent.tab !== 'mark') return
    if (intent.view === 'results') {
      setReached(2)
      setDir(1)
      setStep(2)
    }
    onConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent])

  const go = (next: number) => {
    if (next > reached) return
    setDir(next > step ? 1 : -1)
    setStep(next)
  }

  const onAnalysed = useCallback((a: Analysis) => {
    setAnalysis(a)
    setReached((r) => Math.max(r, 1))
    setDir(1)
    setStep(1)
  }, [])

  /** Start a run and go straight to 结果 — that step draws the batch as
   * pending cells and fills them in one by one, which is where the progress
   * of a run is actually legible. */
  const startGrading = useCallback(async (questionIds: string[]) => {
    begin(questionIds.length)
    setReached(2)
    setDir(1)
    setStep(2)
    const r = await (await api()).start_grading(
      questionIds,
      getSnapshot().target?.sittingId ?? null,
    )
    if (!r.success) {
      notify('bad', r.error ?? '无法开始批改')
      abort()
    }
  }, [])

  return (
    <div className="space-y-4">
      <SegmentedStrip
        items={STEPS.filter(
          (s) => !(analysis?.paper_type === 'mcq' && !handedBack && s.id === '2'),
        )}
        value={String(step)}
        // Greyed by how far the flow has got, not by where you are looking:
        // paging back does not put the later steps out of reach again.
        disabled={new Set(STEPS.slice(reached + 1).map((s) => s.id))}
        onChange={(v) => go(Number(v))}
      />
      <PushTrack step={step} dir={dir}>
        {step === 0 ? (
          <SetupStep analysis={analysis} onAnalysed={onAnalysed} />
        ) : step === 1 && analysis?.paper_type === 'mcq' ? (
          // MCQ detects and scores in one place — there is no per-question
          // mark scheme to review afterwards, so it has no third step.
          <McqStep analysis={analysis} run={run} />
        ) : step === 1 && analysis ? (
          <GradeStep
            analysis={analysis}
            rest={run.target?.rest}
            busy={run.grading}
            onStart={startGrading}
          />
        ) : step === 2 && (analysis || handedBack) ? (
          <ResultsStep run={run} />
        ) : (
          <div className="text-caption text-muted">先在「选卷」里解析一份卷子</div>
        )}
      </PushTrack>
    </div>
  )
}
