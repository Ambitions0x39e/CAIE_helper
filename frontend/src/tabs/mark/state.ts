/** What the 批改 tab holds, and how job events change it.
 *
 * Nothing here imports JSX, so `node --test` can reach it.
 */
import { GRADE_JOB, type JobEvent, MCQ_JOB } from '../../lib/jobs.ts'
import { compareResultKeys, paperOf, resultKey } from './cells.ts'
import type { Analysis, ErrorType, GradeProgress, QuestionResult } from './types.ts'

export interface Run {
  /** The parsed paper 选卷, 核对 and MCQ work on. It can be a later paper than
   * the round below. */
  analysis: Analysis | null
  /** The state a round replaced, until its `sheet` shows that it started. That
   * can be a round still waiting for its own. */
  previous: Run | null
  kind: 'paper' | 'practice' | 'mistakes'
  title: string
  /** What the run grades, as `resultKey`s, in sheet order. */
  queue: string[]
  max: Record<string, number>
  /** Paper → its topic list. A whole paper's is looked up by the paper id
   * typed on the results page. */
  topics: Record<string, Record<string, string> | null>
  results: QuestionResult[]
  grading: boolean
  progress: GradeProgress | null
  /** The graded round's paper id, as typed on the results page. */
  paperId: string
  /** The student's edits, all keyed by `resultKey`. */
  scores: Record<string, string>
  /** The id picked; null is 未分类; absent keeps the model's tag. */
  topicPicks: Record<string, string | null>
  errorPicks: Record<string, ErrorType | null>
  /** The sitting grading was started from, and the questions it still lacks. */
  target: {
    paperId: string
    sittingId: string | null
    rest: string[]
    /** Its answer PDF, or the one parsed for it since; absent when neither is
     * known. */
    answerPath?: string
  } | null
  /** A score is being recorded. */
  confirming: boolean
  mcq: McqRun
}

export interface McqRun {
  /** The ticked question paper picked here; '' is the analysed answer PDF. */
  qpPath: string
  paperId: string
  busy: boolean
  detected: Record<string, string>
  undetected: string[]
  answerKey: Record<string, string>
  manual: Record<string, string>
  scored: { score: number; total: number; per_question: Record<string, boolean> } | null
}

export const EMPTY: Run = {
  analysis: null,
  previous: null,
  kind: 'paper',
  title: '',
  queue: [],
  max: {},
  topics: {},
  results: [],
  grading: false,
  progress: null,
  paperId: '',
  scores: {},
  topicPicks: {},
  errorPicks: {},
  target: null,
  confirming: false,
  mcq: {
    qpPath: '',
    paperId: '',
    busy: false,
    detected: {},
    undetected: [],
    answerKey: {},
    manual: {},
    scored: null,
  },
}

const keyOf = (r: QuestionResult) => resultKey(r.paper_id, r.question)

export function reduce(run: Run, e: JobEvent): Run {
  const next = apply(run, e)
  if (!run.previous || e.type === 'sheet') return next
  // The replaced state hears everything too, so giving it back loses nothing.
  const heard = { ...next, previous: reduce(run.previous, e) }
  // The job died before announcing its round.
  return e.type === 'error' && e.job === GRADE_JOB ? abort(heard) : heard
}

function apply(run: Run, e: JobEvent): Run {
  switch (e.type) {
    case 'analysis':
      return analysed(run, e as unknown as Analysis)
    case 'sheet':
      return {
        ...run,
        previous: null,
        paperId: e.kind === 'paper' ? paperOf(e.queue[0] ?? '') : '',
        kind: e.kind,
        title: e.title,
        queue: e.queue,
        max: e.max,
        topics: e.topics,
        results: [],
        scores: {},
        topicPicks: {},
        errorPicks: {},
        grading: true,
        progress: { done: 0, total: e.queue.length },
      }
    case 'progress':
      return { ...run, progress: { done: e.done, total: e.total } }
    // Cleared by the first question's progress, which replaces the whole value.
    case 'syllabus_fetch':
      return { ...run, progress: run.progress && { ...run.progress, fetching: e.subject_id } }
    // Results arrive as each question lands, not in question order — the
    // whole point of streaming them is that the grid fills in live.
    case 'result': {
      const next = e.result as unknown as QuestionResult
      const others = run.results.filter((r) => keyOf(r) !== keyOf(next))
      return { ...run, results: [...others, next] }
    }
    case 'graded':
      return { ...run, results: e.results as QuestionResult[], progress: null }
    case 'mcq_detected':
      return {
        ...run,
        mcq: {
          ...run.mcq,
          detected: e.detected,
          undetected: e.undetected,
          answerKey: e.answer_key,
          scored: null,
        },
      }
    // Both terminal events are shared by every job, so each is read by name.
    case 'error':
    case 'finished':
      if (e.job === GRADE_JOB) return { ...run, grading: false, progress: null }
      if (e.job === MCQ_JOB) return { ...run, mcq: { ...run.mcq, busy: false } }
      return run
    default:
      return run
  }
}

/** The questions a finished run has no result for, in reading order. */
export function failedKeys(run: Run): string[] {
  if (run.grading) return []
  const done = new Set(run.results.map(keyOf))
  return run.queue.filter((k) => !done.has(k)).sort(compareResultKeys)
}

/** A paper was analysed. The graded round stays: it can still be edited and
 * recorded. A target stays only if it is of this paper. */
function analysed(run: Run, analysis: Analysis): Run {
  const paperId = analysis.paper_id ?? ''
  const target = targetFor(run, paperId)
  const answerPath = analysis.answer_path
  return {
    ...run,
    analysis,
    target: target && answerPath ? { ...target, answerPath } : target,
    mcq: { ...EMPTY.mcq, paperId },
  }
}

/** An analysis made before this page was loaded. It says nothing about the
 * sitting grading is being started from. */
export function restore(run: Run, analysis: Analysis): Run {
  return { ...reduce(run, { ...analysis, type: 'analysis' }), target: run.target }
}

/** The answer PDF 选卷 starts with, for *paperId* or, when null, an uploaded
 * mark scheme. Grading into a sitting never picks up the last parse's: that can
 * be another attempt, and would be recorded over this one. */
export function storedAnswer(run: Run, paperId: string | null): string {
  if (!run.target) return run.analysis?.answer_path ?? ''
  return paperId === null || targetFor(run, paperId) ? (run.target.answerPath ?? '') : ''
}

/** As `modules.sittings.tidy_paper_id` reads a typed one. */
const tidy = (paperId: string | undefined) => paperId?.trim().toLowerCase()

export function targetFor(run: Run, paperId: string | undefined): Run['target'] {
  return tidy(run.target?.paperId) === tidy(paperId) ? run.target : null
}

/** A new round has been asked for: clear the last one before its events land. */
export function begin(run: Run, total: number, kind: Run['kind'] = 'paper'): Run {
  const { analysis, target, mcq, confirming } = run
  return {
    ...EMPTY,
    analysis,
    target,
    mcq,
    confirming,
    previous: run,
    kind,
    grading: true,
    progress: { done: 0, total },
  }
}

/** The round did not start, so the last one is still the one to confirm. Only
 * what `begin` cleared comes back. */
export function abort(run: Run): Run {
  if (!run.previous) return run
  const { kind, title, queue, max, topics, results, grading, progress } = run.previous
  const { paperId, scores, topicPicks, errorPicks } = run.previous
  return {
    ...run,
    previous: run.previous.previous,
    kind,
    title,
    queue,
    max,
    topics,
    results,
    grading,
    progress,
    paperId,
    scores,
    topicPicks,
    errorPicks,
  }
}

/** A score for *paperId* is on record. A target of that paper is used up:
 * recording another answer paper into its sitting would overwrite it. */
export function recorded(run: Run, paperId: string): Run {
  return targetFor(run, paperId) ? { ...run, target: null } : run
}
