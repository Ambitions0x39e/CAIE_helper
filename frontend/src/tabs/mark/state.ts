/** What the 批改 tab holds, and how job events change it.
 *
 * Nothing here imports JSX, so `node --test` can reach it.
 */
import { GRADE_JOB, type JobEvent, MCQ_JOB } from '../../lib/jobs.ts'
import { compareResultKeys, resultKey } from './cells.ts'
import type { ErrorType, GradeProgress, QuestionResult } from './types.ts'

export interface Run {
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
  /** The paper id typed on the results page. */
  paperId: string
  /** The student's edits, all keyed by `resultKey`. */
  scores: Record<string, string>
  /** The id picked; null is 未分类; absent keeps the model's tag. */
  topicPicks: Record<string, string | null>
  errorPicks: Record<string, ErrorType | null>
  /** The sitting grading was started from, and the questions it still lacks. */
  target: { paperId: string; sittingId: string | null; rest: string[] } | null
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
  switch (e.type) {
    case 'analysis':
      return analysed(run, e.paper_id as string)
    case 'sheet':
      return {
        ...run,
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

/** A paper was analysed: the last round is not its. A target stays only if it
 * is of this paper. */
export function analysed(run: Run, paperId: string): Run {
  return {
    ...EMPTY,
    paperId,
    target: run.target?.paperId === paperId ? run.target : null,
    mcq: { ...EMPTY.mcq, paperId },
  }
}
