import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { JobEvent } from '../../lib/jobs.ts'
import {
  EMPTY,
  type Run,
  abort,
  begin,
  failedKeys,
  parse,
  recorded,
  reduce,
  restore,
  storedAnswer,
  targetFor,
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

/** A parse asked for in *run* that found *paperId*'s mark scheme. */
const parsedIn = (run: Run, paperId: string, answer_path?: string) =>
  reduce(parse(run), { ...parsed(paperId), answer_path })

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
  assert.equal(targetFor(old, P), null)

  const again = parsedIn(old, P)
  assert.equal(targetFor(again, P)?.sittingId, 's1')
  assert.deepEqual(targetFor(again, P)?.rest, ['Q2'])
  assert.equal(targetFor(again, Q), null)

  assert.equal(parsedIn(old, Q).target, null)
})

test('批改之前就开始的解析，后来才完也不算', () => {
  for (const id of [P, Q]) {
    const run = reduce({ ...parse(EMPTY), target }, parsed(id))
    assert.equal(run.target, target)
    assert.equal(targetFor(run, P), null)
    assert.equal(targetFor(parsedIn(run, P), P)?.sittingId, 's1')
  }
})

test('解析途中开始一轮批改，不影响这次解析写回去', () => {
  const run = reduce(begin(parse({ ...EMPTY, target }), 3), parsed(P))
  assert.equal(targetFor(run, P)?.sittingId, 's1')
})

test('记进这次作答才放掉 target', () => {
  assert.equal(recorded(inForce, P, 's1').target, null)
  assert.equal(recorded(inForce, Q, 's1').target, inForce.target)
  // An earlier round of the same paper, recorded as a sitting of its own.
  assert.equal(recorded(inForce, P, 's2').target, inForce.target)
  assert.equal(recorded({ ...EMPTY, target }, P, 's2').target, target)
  const nowhere = parsedIn({ ...EMPTY, target: { ...target, sittingId: null } }, P)
  assert.equal(recorded(nowhere, P, 's2').target, null)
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
  const typed = { ...target, paperId: ` ${P.toUpperCase()}` }
  assert.equal(targetFor(inForce, ` ${P.toUpperCase()} `), inForce.target)
  assert.equal(targetFor(parsedIn({ ...EMPTY, target: typed }, P), P)?.sittingId, 's1')
  assert.equal(targetFor(inForce, undefined), null)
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
    assert.equal(targetFor(run, P), null)
    assert.equal(storedAnswer(run, P), '')
  }
  // Read back while the parse for this sitting is still running.
  const late = restore(parse(pending), { ready: true, paper_id: P })
  assert.equal(targetFor(late, P), null)
  assert.equal(targetFor(reduce(late, parsed(P)), P)?.sittingId, 's1')
})

test('sheet 之前又交一份被拒，前一轮照样在跑，再前一轮也还在', () => {
  const first = begin(graded, 3)
  const refused = abort(begin(first, 5, 'mistakes'))
  assert.deepEqual(refused, first)
  assert.deepEqual(reduce(refused, sheet(Q)).queue, [`${Q}:Q1`])
  assert.deepEqual(roundOfA(abort(refused)), roundOfA(graded))
})
