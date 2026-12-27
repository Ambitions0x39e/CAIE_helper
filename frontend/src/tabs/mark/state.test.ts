import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { JobEvent } from '../../lib/jobs.ts'
import {
  EMPTY,
  type Run,
  abort,
  activeTarget,
  begin,
  enter,
  failedKeys,
  parse,
  recorded,
  reduce,
  refuse,
  restore,
  storedAnswer,
} from './state.ts'
import type { QuestionResult } from './types.ts'

const P = '9702_s23_qp_21'

const result = (question: string, total: number): QuestionResult => ({
  paper_id: P,
  question,
  marks: [],
  total,
  max: 5,
  comment: '',
  topic: null,
  error_type: null,
})

const landed = (question: string, total: number): JobEvent => ({
  type: 'result',
  result: { ...result(question, total) },
})

const graded: Run = {
  ...EMPTY,
  queue: [`${P}:Q10`, `${P}:Q2`, `${P}:Q1`],
  results: [result('Q1', 3)],
  paperId: P,
  scores: { [`${P}:Q1`]: '4' },
  topicPicks: { [`${P}:Q1`]: null },
  errorPicks: { [`${P}:Q1`]: 'slip' },
}

test('重批的结果并进来，别的题和改动不动', () => {
  const run = reduce({ ...graded, grading: true }, landed('Q2', 2))
  assert.deepEqual(run.results, [result('Q1', 3), result('Q2', 2)])
  assert.deepEqual(run.scores, graded.scores)
  assert.deepEqual(run.topicPicks, graded.topicPicks)
  assert.deepEqual(run.errorPicks, graded.errorPicks)
  assert.deepEqual(failedKeys({ ...run, grading: false }), [`${P}:Q10`])
})

test('同一题的结果来两次只留后一个', () => {
  const run = reduce(reduce(graded, landed('Q2', 1)), landed('Q2', 4))
  assert.deepEqual(run.results, [result('Q1', 3), result('Q2', 4)])
})

test('还在跑的时候没有失败的题', () => {
  assert.deepEqual(failedKeys({ ...graded, grading: true }), [])
  assert.deepEqual(failedKeys(graded), [`${P}:Q2`, `${P}:Q10`])
})

test('整个任务失败时停下来，结果还在', () => {
  const busy = { ...graded, grading: true, mcq: { ...graded.mcq, busy: true } }
  const dead = reduce(busy, { type: 'error', job: '批改', message: 'x' })
  assert.equal(dead.grading, false)
  assert.equal(dead.progress, null)
  assert.deepEqual(dead.results, graded.results)
  assert.equal(reduce(busy, { type: 'error', job: '识别答案', message: 'x' }).mcq.busy, false)
  assert.equal(reduce(busy, { type: 'finished', job: '解析' }).grading, true)
})

test('识别结果进状态，识别时填过的手动答案留着', () => {
  const typed: Run = {
    ...EMPTY,
    mcq: { ...EMPTY.mcq, busy: true, manual: { '1': 'B' } },
  }
  const run = reduce(typed, {
    type: 'mcq_detected',
    detected: { '2': 'C' },
    undetected: ['1'],
    answer_key: { '1': 'B', '2': 'D' },
  })
  assert.deepEqual(run.mcq.detected, { '2': 'C' })
  assert.deepEqual(run.mcq.undetected, ['1'])
  assert.deepEqual(run.mcq.answerKey, { '1': 'B', '2': 'D' })
  assert.deepEqual(run.mcq.manual, { '1': 'B' })
  assert.equal(reduce(run, { type: 'finished', job: '识别答案' }).mcq.busy, false)
})

const Q = '9702_s23_qp_22'

const parsed = (paperId: string) => ({ type: 'analysis' as const, ready: true, paper_id: paperId })

const sheet = (paperId: string): JobEvent => ({
  type: 'sheet',
  kind: 'paper',
  export_id: null,
  title: '',
  queue: [`${paperId}:Q1`],
  max: { [`${paperId}:Q1`]: 5 },
  topics: {},
  skipped: [],
})

const target = { paperId: P, sittingId: 's1', rest: ['Q2'] }

/** A parse of an uploaded mark scheme, which said it was *paperId*'s. */
const parsedIn = (run: Run, paperId: string, answer_path?: string) =>
  reduce(parse(run, null), { ...parsed(paperId), answer_path })

/** The sitting a round graded now would go into. */
const into = (run: Run) => activeTarget(run)?.sittingId ?? null

const inForce = parsedIn({ ...EMPTY, target }, P)

const roundOfA = (run: Run) => ({
  queue: run.queue,
  results: run.results,
  scores: run.scores,
  topicPicks: run.topicPicks,
  errorPicks: run.errorPicks,
  paperId: run.paperId,
})

test('解析下一份时上一份的批改留着，开始新一轮才清', () => {
  const before: Run = {
    ...graded,
    target,
    mcq: { ...EMPTY.mcq, detected: { '1': 'A' }, manual: { '2': 'B' }, qpPath: 'a.pdf' },
  }
  const run = parsedIn(before, Q)
  assert.deepEqual(roundOfA(run), roundOfA(graded))
  assert.equal(run.analysis?.paper_id, Q)
  assert.deepEqual(run.mcq, { ...EMPTY.mcq, paperId: Q })
  assert.equal(run.target, null)

  const next = reduce(begin(run, 1), sheet(Q))
  assert.deepEqual(roundOfA(next), {
    queue: [`${Q}:Q1`],
    results: [],
    scores: {},
    topicPicks: {},
    errorPicks: {},
    paperId: Q,
  })
  assert.equal(next.analysis, run.analysis)
})

test('从某次作答进来，之后解析的同一份卷才写回去', () => {
  const old = { ...parsedIn(EMPTY, P), target }
  assert.equal(into(old), null)

  const again = parsedIn(old, P)
  assert.equal(into(again), 's1')
  assert.deepEqual(activeTarget(again)?.rest, ['Q2'])

  assert.equal(parsedIn(old, Q).target, null)
})

test('批改之前就开始的解析，后来才完也不算', () => {
  for (const id of [P, Q]) {
    const run = reduce({ ...parse(EMPTY, id), target }, parsed(id))
    assert.equal(run.target, target)
    assert.equal(into(run), null)
    assert.equal(into(parsedIn(run, P)), 's1')
  }
})

test('中途走开，再从导航进来解析同一份卷，不写回去', () => {
  const back = enter({ ...EMPTY, target })
  assert.equal(back.target, null)
  assert.equal(into(parsedIn(back, P)), null)
})

test('解析过再走开，回来还能批改那一轮，再解析就不算了', () => {
  const back = enter(inForce)
  assert.equal(into(back), 's1')
  assert.equal(into(parsedIn(back, P)), null)
  assert.equal(into(enter(back)), 's1')
})

test('解析途中走开，那次解析照样写回去，再下一次不算', () => {
  const running = parse({ ...EMPTY, target }, P)
  const back = reduce(enter(running), parsed(P))
  assert.equal(into(back), 's1')
  assert.equal(into(parsedIn(back, P)), null)
})

test('没走开，换一份答卷再解析还写回去', () => {
  assert.equal(into(parsedIn(inForce, P, 'other.pdf')), 's1')
})

test('走开之后，选卷带的是上次解析的答卷', () => {
  const run = enter(parsedIn({ ...EMPTY, target }, P, 'a.pdf'))
  assert.equal(storedAnswer(run, P), 'a.pdf')
  assert.equal(storedAnswer(run, Q), 'a.pdf')
})

test('选了已下载的卷，按选的认，不按封面上读到的认', () => {
  const misread = reduce(parse({ ...EMPTY, target }, P), parsed(Q))
  assert.equal(into(misread), 's1')
  // Recorded under the paper picked, or it would miss the sitting.
  assert.equal(misread.mcq.paperId, P)
  assert.equal(reduce(begin(misread, 1), sheet(Q)).paperId, P)
  assert.equal(reduce(parse({ ...EMPTY, target }, Q), parsed(P)).target, null)
})

test('解析被拒，正在跑的那次解析和 target 都不变', () => {
  const before = { ...parse(EMPTY, P), target }
  assert.deepEqual(refuse(parse(before, P), before), before)
  // The older parse lands ahead of the refusal.
  const landed = refuse(reduce(parse(before, P), parsed(P)), before)
  assert.equal(landed.target, target)
  assert.equal(into(landed), null)
  assert.equal(into(parsedIn(landed, P)), 's1')
  // One for this sitting was already running, and the student has been away.
  const own = enter(parse({ ...EMPTY, target }, P))
  assert.equal(into(reduce(refuse(parse(own, P), own), parsed(P))), 's1')
  assert.equal(into(refuse(reduce(parse(own, P), parsed(P)), own)), 's1')
})

test('解析途中开始一轮批改，不影响这次解析写回去', () => {
  const run = reduce(begin(parse({ ...EMPTY, target }, P), 3), parsed(P))
  assert.equal(into(run), 's1')
})

test('记进这次作答才放掉 target', () => {
  assert.equal(recorded(inForce, 's1').target, null)
  // An earlier round of the same paper, recorded as a sitting of its own.
  assert.equal(recorded(inForce, 's2').target, inForce.target)
  assert.equal(recorded({ ...EMPTY, target }, 's2').target, target)
  const nowhere = parsedIn({ ...EMPTY, target: { ...target, sittingId: null } }, P)
  assert.equal(recorded(nowhere, 's2').target, null)
})

test('从手填的作答批了一部分，另记一次之后放掉 target', () => {
  const partly = reduce(begin(inForce, 1), sheet(P))
  assert.equal(into(partly), 's1')
  const after = recorded(partly, 's2')
  assert.equal(after.target, null)
  // Another parse of the same paper does not find it again.
  assert.equal(into(parsedIn(after, P)), null)
  // Asked for again from its page while the first round was still open.
  const asked = parsedIn({ ...partly, target }, P)
  assert.equal(into(recorded(asked, 's2')), 's1')
  // The round that started from it was replaced by a hand-back's.
  const handed = reduce(begin(partly, 1, 'practice'), { ...sheet(P), kind: 'practice' } as JobEvent)
  assert.equal(into(recorded(handed, 's2')), 's1')
})

test('没开始成的一轮把上一轮还回来，期间的事不丢', () => {
  const run = reduce(begin(graded, 3), parsed(Q))
  const back = abort(run)
  assert.deepEqual(roundOfA(back), roundOfA(graded))
  assert.equal(back.grading, false)
  assert.equal(back.progress, null)
  assert.equal(back.analysis?.paper_id, Q)
  assert.equal(back.mcq.paperId, Q)
  assert.equal(back.previous, null)
})

test('期间结束的任务不会让 grading 回到 true', () => {
  const busy: Run = { ...graded, grading: true }
  const over = reduce(begin(busy, 3), { type: 'finished', job: '批改' })
  assert.equal(abort(over).grading, false)
})

test('开始后、sheet 之前就失败，上一轮回来；之后失败不回退', () => {
  const failed: JobEvent = { type: 'error', job: '批改', message: 'x' }
  const early = reduce(begin(graded, 3, 'mistakes'), failed)
  assert.deepEqual(roundOfA(early), roundOfA(graded))
  assert.equal(early.kind, 'paper')
  assert.equal(early.grading, false)

  const late = reduce(reduce(begin(graded, 1), sheet(Q)), failed)
  assert.deepEqual(late.queue, [`${Q}:Q1`])
  assert.equal(late.grading, false)
})

test('卷号的空格和大小写不同也认得是同一份', () => {
  const untidy = ` ${P.toUpperCase()} `
  assert.equal(into(parsedIn({ ...EMPTY, target }, untidy)), 's1')
  assert.equal(into(parsedIn({ ...EMPTY, target: { ...target, paperId: untidy } }, P)), 's1')
})

test('从某次作答进来，只带那次自己的答卷', () => {
  const old = { ready: true, paper_id: P, answer_path: 'other.pdf' }
  const run: Run = { ...EMPTY, analysis: old, target }
  assert.equal(storedAnswer(run, P), '')
  const own = { ...run, target: { ...target, answerPath: 'own.pdf' } }
  assert.equal(storedAnswer(own, P), 'own.pdf')
  assert.equal(storedAnswer(own, null), 'own.pdf')
  assert.equal(storedAnswer(own, Q), '')
  // Parsed since: that is the answer paper this sitting is being graded from.
  assert.equal(storedAnswer(parsedIn(own, P, 'new.pdf'), P), 'new.pdf')
  assert.equal(storedAnswer(parsedIn(own, P), P), 'own.pdf')
})

test('平时进批改，带的是上次解析的答卷', () => {
  const analysis = { ready: true, paper_id: P, answer_path: 'last.pdf' }
  assert.equal(storedAnswer({ ...EMPTY, analysis }, Q), 'last.pdf')
  assert.equal(storedAnswer(EMPTY, P), '')
})

test('读回以前的解析，不动正要批改的那次作答', () => {
  const pending = { ...EMPTY, target }
  for (const id of [P, Q]) {
    const run = restore(pending, { ready: true, paper_id: id, answer_path: 'other.pdf' })
    assert.equal(run.analysis?.paper_id, id)
    assert.equal(run.target, target)
    assert.equal(into(run), null)
    assert.equal(storedAnswer(run, P), '')
  }
  // Read back while the parse for this sitting is still running.
  const late = restore(parse(pending, P), { ready: true, paper_id: P })
  assert.equal(into(late), null)
  assert.equal(into(reduce(late, parsed(P))), 's1')
})

test('sheet 之前又交一份被拒，前一轮照样在跑，再前一轮也还在', () => {
  const first = begin(graded, 3)
  const refused = abort(begin(first, 5, 'mistakes'))
  assert.deepEqual(refused, first)
  assert.deepEqual(reduce(refused, sheet(Q)).queue, [`${Q}:Q1`])
  assert.deepEqual(roundOfA(abort(refused)), roundOfA(graded))
})
