/** Run with `pnpm test` (node --test, no framework dependency).
 *
 * These pin which sittings every number on screen is made of.
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  bySyllabus,
  gradedAs,
  lastTotal,
  latestOf,
  localDay,
  practisedIn,
  sittingsOf,
  stats,
  subjectsOf,
  tally,
  whole,
} from './sittings.ts'
import type { ExportRecord, Sitting } from './types.ts'

let n = 0
const sat = (source: string, raw: number, total: number, done_at: string,
  extra: Partial<Sitting> = {}): Sitting => ({
  sitting_id: `s${++n}`,
  kind: 'paper',
  source,
  title: source,
  done_at,
  score_raw: raw,
  score_total: total,
  missing: [],
  answer_path: '',
  percentage: Math.round((raw / total) * 10000) / 100,
  partial: false,
  ...extra,
})

describe('whole — by the moment done, whatever order it arrives in', () => {
  test('最近看的是日期，不是考季', () => {
    const list = [
      sat('9702_m25_qp_21', 30, 60, '2026-10-01T10:00:00+08:00'),
      sat('9702_w25_qp_21', 54, 60, '2026-08-01T10:00:00+08:00'),
    ]
    assert.equal(stats(list)?.latest, 50)
  })

  test('时区不同的日期按时刻排', () => {
    const later = sat('9702_s25_qp_21', 1, 60, '2026-09-30T18:00:00+00:00')
    const earlier = sat('9702_s25_qp_22', 1, 60, '2026-10-01T01:00:00+08:00')
    assert.deepEqual(whole([later, earlier]), [earlier, later])
  })
})

describe('stats — whole, complete papers only', () => {
  const paper = sat('9702_s25_qp_21', 45, 60, '2026-10-01T10:00:00+08:00')

  test('partial、练习、错题都不进统计', () => {
    const others = [
      sat('9702_s25_qp_22', 1, 60, '2026-10-02T10:00:00+08:00',
        { partial: true, missing: ['9702_s25_qp_22:Q1'] }),
      sat('exp1', 2, 20, '2026-10-03T10:00:00+08:00', { kind: 'practice' }),
      sat('exp2', 20, 20, '2026-10-04T10:00:00+08:00', { kind: 'mistakes' }),
    ]
    assert.deepEqual(stats([paper, ...others]), stats([paper]))
    assert.deepEqual(tally([paper, ...others]), tally([paper]))
    assert.deepEqual(bySyllabus([paper, ...others]), [['9702', [paper]]])
    assert.equal(latestOf(others, '9702_s25_qp_22'), null)
  })

  test('同一份卷两次都算', () => {
    const again = sat('9702_s25_qp_21', 57, 60, '2026-10-05T10:00:00+08:00')
    assert.deepEqual(stats([again, paper]), {
      count: 2, average: 85, best: 95, latest: 95,
    })
    assert.equal(latestOf([again, paper], '9702_s25_qp_21'), again)
  })

  test('一次作答一个单位', () => {
    const t = tally([
      sat('9702_s24_qp_11', 40, 50, '2026-01-01T00:00:00Z'),
      sat('9709_s24_qp_12', 30, 60, '2026-01-02T00:00:00Z'),
    ])
    assert.equal(t.total, 2)
    assert.ok(Math.abs(t.earned - 1.3) < 1e-9)
    assert.ok(Math.abs(t.lost - 0.7) < 1e-9)
  })

  test('没有整卷作答时没有统计', () => {
    assert.equal(stats([]), null)
  })

  test('科目按代码排，组内旧的在前', () => {
    const list = [
      sat('9709_s24_qp_12', 1, 75, '2026-01-01T00:00:00Z'),
      sat('9702_s24_qp_22', 1, 60, '2026-03-01T00:00:00Z'),
      sat('9702_s24_qp_21', 1, 60, '2026-02-01T00:00:00Z'),
    ]
    assert.deepEqual(
      bySyllabus(list).map(([code, of]) => [code, of.map((s) => s.source)]),
      [
        ['9702', ['9702_s24_qp_21', '9702_s24_qp_22']],
        ['9709', ['9709_s24_qp_12']],
      ],
    )
  })
})

test('满分取同一卷别上一次的', () => {
  const list = [
    sat('9702_s25_qp_21', 45, 60, '2026-10-01T10:00:00+08:00'),
    sat('9702_s24_qp_22', 40, 50, '2026-01-01T10:00:00+08:00'),
    sat('9709_s25_qp_41', 40, 50, '2026-10-02T10:00:00+08:00'),
  ]
  assert.equal(lastTotal(list, '9702_w25_qp_23'), 60)
  assert.equal(lastTotal(list, '9702_w25_qp_41'), null)
})

test('导出是否交回看有没有作答', () => {
  const first = sat('exp1', 5, 20, '2026-10-01T10:00:00+08:00', { kind: 'practice' })
  const second = sat('exp1', 9, 20, '2026-10-02T10:00:00+08:00',
    { kind: 'practice', partial: true, missing: ['9702_s25_qp_21:Q1'] })
  assert.equal(gradedAs([second, first], 'exp1'), second)
  assert.equal(gradedAs([first], 'exp2'), null)
})

describe('practisedIn', () => {
  const id = '9702_s25_qp_21'
  const at = '2026-10-01T10:00:00+08:00'
  const exported = (export_id: string, ...questions: [string, string][]): ExportRecord => ({
    export_id,
    kind: 'practice',
    title: export_id,
    created_at: at,
    questions: questions.map(([paper_id, question_id]) => ({ paper_id, question_id })),
    question_count: questions.length,
  })
  const back = (exportId: string, extra: Partial<Sitting> = {}) =>
    sat(exportId, 5, 20, at, { kind: 'practice', ...extra })

  test('练过几题只数交回过的，不重复数', () => {
    const exports = [exported('exp1', [id, 'Q3']), exported('exp2', [id, 'Q3'], [id, 'Q5'])]
    assert.equal(practisedIn([], exports, id), 0)
    assert.equal(practisedIn([back('exp1')], exports, id), 1)
    assert.equal(practisedIn([back('exp1'), back('exp2')], exports, id), 2)
  })

  test('只数这份卷的，小问归到大题，卷号不分大小写', () => {
    const exports = [
      exported('exp1', [id, 'Q3a'], [id, 'Q3b'], ['9702_s25_qp_22', 'Q4']),
    ]
    assert.equal(practisedIn([back('exp1')], exports, id.toUpperCase()), 1)
  })

  test('批了一部分也是交回过', () => {
    const half = back('exp1', { partial: true, missing: [`${id}:Q5`] })
    assert.equal(practisedIn([half], [exported('exp1', [id, 'Q3'], [id, 'Q5'])], id), 2)
  })
})

test('localDay 用本地时区', () => {
  const at = new Date(2026, 9, 1, 0, 30)
  assert.equal(localDay(at.toISOString()), '2026-10-01')
})

test('科目取标题里独立的四位数字', () => {
  const at = '2026-10-01T10:00:00+08:00'
  const titled = (title: string) => subjectsOf(sat('exp1', 1, 2, at, { title }))
  assert.deepEqual(titled('9702_s25_qp_21'), ['9702'])
  assert.deepEqual(titled('9702 P4 · 17'), ['9702'])
  assert.deepEqual(titled('错题 · 9702 9231'), ['9702', '9231'])
})

test('一份卷的作答不分大小写', () => {
  const s = sat('9702_s25_qp_21', 45, 60, '2026-10-01T10:00:00+08:00', { partial: true })
  const done = sat('9702_s25_qp_21', 50, 60, '2026-09-01T10:00:00+08:00')
  const all = [s, done, sat('9702_s25_qp_22', 1, 60, '2026-10-02T10:00:00+08:00')]
  assert.deepEqual(sittingsOf(all, '9702_S25_QP_21'), [s, done])
  assert.equal(latestOf(all, '9702_S25_QP_21'), done)
})
