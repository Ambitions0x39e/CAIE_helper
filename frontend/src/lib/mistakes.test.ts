import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lostByTopic } from './mistakes.ts'
import type { MistakeRecord } from './types.ts'

const missed = (paper_id: string, topic_name: string | null, score: number, max_score: number) =>
  ({ paper_id, topic_name, score, max_score }) as MistakeRecord

test('按丢的分排，不按题数；同名 topic 分科目；没有 topic 的不算', () => {
  const got = lostByTopic([
    missed('9701_s25_qp_21', 'Equilibria', 1, 2),
    missed('9701_w25_qp_21', 'Equilibria', 0, 1),
    missed('9231_s25_qp_31', 'Momentum', 1, 9),
    missed('9702_s25_qp_21', 'Momentum', 2, 3),
    missed('9702_s25_qp_21', null, 0, 20),
  ])
  assert.deepEqual(
    got.map((t) => [t.key, t.lost]),
    [
      ['9231 · Momentum', 8],
      ['9701 · Equilibria', 2],
      ['9702 · Momentum', 1],
    ],
  )
})
