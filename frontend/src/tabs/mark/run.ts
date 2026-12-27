import { api } from '../../lib/bridge'
import { GRADE_JOB, MCQ_JOB, onJobEvent } from '../../lib/jobs'
import { notify } from '../../ui/Toast'
import * as transition from './state'
import { EMPTY, type McqRun, type Run, failedKeys, reduce } from './state'

export type { Run }

/** The tab's state, held at module scope rather than in its components: a
 * hand-back starts from 练习, and its first events arrive before 批改 has
 * mounted to hear them, and switching tabs unmounts every component. A
 * listener bound with the module never misses an event. */
let state: Run = EMPTY
const listeners = new Set<() => void>()

export function patch(next: Partial<Run>) {
  state = { ...state, ...next }
  for (const l of listeners) l()
}

export function patchMcq(next: Partial<McqRun>) {
  patch({ mcq: { ...state.mcq, ...next } })
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const getSnapshot = (): Run => state

export function begin(total: number, kind: Run['kind'] = 'paper') {
  patch(transition.begin(state, total, kind))
}

export function abort() {
  patch(transition.abort(state))
}

export function recorded(sittingId: string | undefined) {
  patch(transition.recorded(state, sittingId))
}

export function enter() {
  patch(transition.enter(state))
}

/** A parse is being asked for. Returns what to call if it is refused. */
export function parse(paperId: string | null): () => void {
  const before = state
  patch(transition.parse(state, paperId))
  return () => patch(transition.refuse(state, before))
}

/** What a rejected bridge call says. */
export const why = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Grade the questions the finished run has no result for. */
export async function retry(): Promise<void> {
  const keys = failedKeys(state)
  // Set ahead of the call: the job's `finished` can arrive before it returns.
  patch({ grading: true, progress: { done: 0, total: keys.length } })
  try {
    const r = await (await api()).retry_grading(keys)
    if (r.success) return
    notify('bad', r.error ?? '无法开始批改')
  } catch (err) {
    notify('bad', `无法开始批改：${why(err)}`)
  }
  patch({ grading: false, progress: null })
}

onJobEvent((e) => {
  patch(reduce(state, e))
  if (e.type === 'sheet') {
    if (e.skipped.length > 0) notify('warn', `未批改：${e.skipped.join('；')}`)
  } else if (e.type === 'graded') {
    if (e.failures.length > 0) {
      const [first] = e.failures
      notify(
        'bad',
        e.failures.length === 1
          ? `${first.question} 批改失败：${first.error}`
          : `${e.failures.length} 题批改失败，第一个是 ${first.question}：${first.error}`,
      )
    }
  } else if (e.type === 'mcq_progress') notify('warn', `正在识别第 ${e.batch}/${e.total} 页…`)
  else if (e.type === 'mcq_detected') {
    if (e.undetected.length > 0) {
      notify('warn', `${e.undetected.length} 题没识别出来：${e.undetected.join(', ')}`)
    }
  } else if (e.type === 'error' && e.job === GRADE_JOB) notify('bad', `批改失败：${e.message}`)
  else if (e.type === 'error' && e.job === MCQ_JOB) notify('bad', e.message)
})
