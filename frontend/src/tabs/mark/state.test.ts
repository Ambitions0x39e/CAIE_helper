import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { JobEvent } from '../../lib/jobs.ts'
import { EMPTY, type Run, analysed, failedKeys, reduce } from './state.ts'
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

test('解析了另一份卷，上一轮的结果、改动、识别结果全清', () => {
  const before: Run = {
    ...graded,
    target: { paperId: P, sittingId: 's1', rest: ['Q2'] },
    mcq: { ...EMPTY.mcq, detected: { '1': 'A' }, manual: { '2': 'B' } },
  }
  const other = '9702_s23_qp_22'
  const run = analysed(before, other)
  assert.deepEqual(run, { ...EMPTY, paperId: other, mcq: { ...EMPTY.mcq, paperId: other } })
  // The parse event does it, so it happens with 批改 unmounted too.
  assert.deepEqual(reduce(before, { type: 'analysis', paper_id: other }), run)
})

test('从某次作答进来，解析的是同一份卷才写回去', () => {
  const target = { paperId: P, sittingId: 's1', rest: ['Q2'] }
  assert.deepEqual(analysed({ ...EMPTY, target }, P).target, target)
  assert.equal(analysed({ ...EMPTY, target }, '9702_s23_qp_22').target, null)
})
