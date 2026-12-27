/** Run with `pnpm test`. These pin which block of the panel a question lands
 * in, and in what order. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Sitting, SittingQuestion } from '../lib/types.ts'
import { group } from './questions.ts'

const A = '9231_s25_qp_31'
const B = '9231_s25_qp_32'

const q = (
  paper_id: string, question_id: string, score: number, max_score: number,
  topic_name: string | null = 'Momentum',
): SittingQuestion => ({
  paper_id,
  question_id,
  topic_id: topic_name && '3.6',
  topic_name,
  error_type: null,
  score,
  max_score,
  comment: '',
  marks: [],
  editable: true,
})

const sitting = (missing: string[] = []): Sitting => ({
  sitting_id: 's1',
  kind: 'practice',
  source: 'e1',
  title: '9231 P3 · 3.6',
  done_at: '2026-10-11T10:00:00+08:00',
  score_raw: 0,
  score_total: 1,
  missing,
  answer_path: '',
  percentage: 0,
  partial: missing.length > 0,
})

test('丢分、没批到、全对各归各的', () => {
  const lost = [q(A, 'Q2', 1, 3), q(A, 'Q10', 0, 2), q(B, 'Q1', 4.5, 5)]
  const right = q(A, 'Q3', 3, 3)
  const got = group(sitting([`${B}:Q10`, `${B}:Q2a`, `${A}:Q9`]), [
    lost[2], right, lost[1], lost[0],
  ])
  assert.deepEqual(got.lost, lost)
  assert.deepEqual(got.missing, [`${A}:Q9`, `${B}:Q2a`, `${B}:Q10`])
  assert.deepEqual(got.full, [{ paperId: A, questions: [right] }])
})

test('全对的按卷并成一行，题号按数字排', () => {
  const two = q(A, 'Q2', 3, 3)
  const ten = q(A, 'Q10', 6, 6)
  const other = q(B, 'Q1', 2, 2)
  assert.deepEqual(group(sitting(), [other, ten, two]).full, [
    { paperId: A, questions: [two, ten] },
    { paperId: B, questions: [other] },
  ])
})

test('只有一个 topic 才提到页头', () => {
  const topicOf = (...names: (string | null)[]) =>
    group(sitting(), names.map((name, i) => q(A, `Q${i + 1}`, 1, 3, name))).topic
  assert.equal(topicOf('Momentum', 'Momentum'), 'Momentum')
  assert.equal(topicOf('Momentum', 'Vectors'), null)
  assert.equal(topicOf('Momentum', null), null)
  assert.equal(topicOf(null), null)
  assert.equal(topicOf(), null)
})

test('有编号没名字的 topic 用编号', () => {
  assert.equal(group(sitting(), [{ ...q(A, 'Q1', 1, 3), topic_name: null, topic_id: '3.6' }]).topic, '3.6')
})
