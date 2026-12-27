import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import { onJobEvent } from '../../lib/jobs'
import { PushTrack } from '../../ui/PushTrack'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { notify } from '../../ui/Toast'
import { GradeStep } from './GradeStep'
import { McqStep } from './McqStep'
import { ResultsStep } from './ResultsStep'
import { abort, begin, enter, getSnapshot, patch, subscribe, why } from './run'
import { SetupStep } from './SetupStep'
import { activeTarget, restore } from './state'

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
  const run = useSyncExternalStore(subscribe, getSnapshot)
  const { analysis } = run
  /** A hand-back is graded without a paper analysed here. */
  const handedBack = run.kind !== 'paper'
  const [step, setStep] = useState(() => (getSnapshot().kind !== 'paper' ? 2 : 0))
  /** How far the flow has actually got. Looking back does not undo progress,
   * so anything past this stays unreachable. */
  const [reached, setReached] = useState(() => (getSnapshot().queue.length > 0 ? 2 : 0))
  const [dir, setDir] = useState(1)
  /** The paper 选卷 opens on, when grading was asked for elsewhere. */
  const [wanted, setWanted] = useState(() =>
    intent?.view === 'setup' ? (intent.param ?? '') : '',
  )

  // Coming here to grade a sitting brings the `setup` intent; any other way in
  // is a fresh start.
  useEffect(() => {
    if (intent?.view !== 'setup') enter()
    // The way in is the first render's; the intent is cleared once acted on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The analysis lives on the Python side, so a reload picks it back up
  // instead of paying for another vision-model call. An analysis already held
  // here is at least as new.
  useEffect(() => {
    api()
      .then((a) => a.analysis())
      .then((a) => {
        if (a.ready && !getSnapshot().analysis)
          patch(restore(getSnapshot(), a))
      })
      .catch(() => undefined)
  }, [])

  // A finished parse moves on from 选卷 only; any other step stays put.
  useEffect(
    () =>
      onJobEvent((e) => {
        if (e.type !== 'analysis') return
        setDir(1)
        setStep((s) => (s === 0 ? 1 : s))
      }),
    [],
  )

  useEffect(() => {
    if (!intent || intent.tab !== 'mark') return
    if (intent.view === 'results') {
      setReached(2)
      setDir(1)
      setStep(2)
    } else if (intent.view === 'setup') {
      setWanted(intent.param ?? '')
      setDir(-1)
      setStep(0)
    }
    onConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent])

  const rest = activeTarget(run)?.rest

  const furthest = Math.max(reached, analysis ? 1 : 0)

  const go = (next: number) => {
    if (next > furthest) return
    setDir(next > step ? 1 : -1)
    setStep(next)
  }

  /** Start a run and go straight to 结果 — that step draws the batch as
   * pending cells and fills them in one by one, which is where the progress
   * of a run is actually legible. */
  const startGrading = useCallback(async (questionIds: string[]) => {
    begin(questionIds.length)
    setReached(2)
    setDir(1)
    setStep(2)
    try {
      const sittingId = activeTarget(getSnapshot())?.sittingId ?? null
      const r = await (await api()).start_grading(questionIds, sittingId)
      if (r.success) return
      notify('bad', r.error ?? '无法开始批改')
    } catch (err) {
      notify('bad', `无法开始批改：${why(err)}`)
    }
    abort()
  }, [])

  return (
    <div className="space-y-4">
      <SegmentedStrip
        items={STEPS.filter(
          // An MCQ paper has no third step of its own; a graded round does.
          (s) =>
            s.id !== '2' ||
            analysis?.paper_type !== 'mcq' ||
            run.grading ||
            run.queue.length > 0,
        )}
        value={String(step)}
        // Greyed by how far the flow has got, not by where you are looking:
        // paging back does not put the later steps out of reach again.
        disabled={new Set(STEPS.slice(furthest + 1).map((s) => s.id))}
        onChange={(v) => go(Number(v))}
      />
      <PushTrack step={step} dir={dir}>
        {step === 0 ? (
          <SetupStep key={wanted} run={run} wanted={wanted} />
        ) : step === 1 && analysis?.paper_type === 'mcq' ? (
          // MCQ detects and scores in one place — there is no per-question
          // mark scheme to review afterwards, so it has no third step.
          <McqStep analysis={analysis} run={run} />
        ) : step === 1 && analysis ? (
          // Its ticks are of one paper's questions, and start from `rest`.
          <GradeStep
            key={`${analysis.paper_id}:${Object.keys(analysis.questions ?? {}).join()}:${rest}`}
            analysis={analysis}
            rest={rest}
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
