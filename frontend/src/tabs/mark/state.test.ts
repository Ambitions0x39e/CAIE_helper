import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { JobEvent } from '../../lib/jobs.ts'
import {
  EMPTY,
  type Run,
  abort,
  begin,
  failedKeys,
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
  const run = reduce(before, parsed(Q))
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

test('从某次作答进来，解析的是同一份卷才写回去', () => {
  assert.deepEqual(reduce({ ...EMPTY, target }, parsed(P)).target, target)
  assert.equal(reduce({ ...EMPTY, target }, parsed(Q)).target, null)
  assert.equal(targetFor({ ...EMPTY, target }, P), target)
  assert.equal(targetFor({ ...EMPTY, target }, Q), null)
})

test('记录成功后只放掉这份卷的 target', () => {
  assert.equal(recorded({ ...EMPTY, target }, P).target, null)
  assert.equal(recorded({ ...EMPTY, target }, Q).target, target)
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
  assert.equal(targetFor({ ...EMPTY, target }, ` ${P.toUpperCase()} `), target)
  assert.equal(targetFor({ ...EMPTY, target: typed }, P), typed)
  assert.equal(targetFor({ ...EMPTY, target }, undefined), null)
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
  const parsedAgain = reduce(own, { ...parsed(P), answer_path: 'new.pdf' })
  assert.equal(storedAnswer(parsedAgain, P), 'new.pdf')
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
    assert.equal(storedAnswer(run, P), '')
  }
})

test('sheet 之前又交一份被拒，前一轮照样在跑，再前一轮也还在', () => {
  const first = begin(graded, 3)
  const refused = abort(begin(first, 5, 'mistakes'))
  assert.deepEqual(refused, first)
  assert.deepEqual(reduce(refused, sheet(Q)).queue, [`${Q}:Q1`])
  assert.deepEqual(roundOfA(abort(refused)), roundOfA(graded))
})
