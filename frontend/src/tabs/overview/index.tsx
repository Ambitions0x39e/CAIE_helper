import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import { bySyllabus, gradedAs, localDay, pct, stats, tally } from '../../lib/sittings'
import type { ExportRecord, SyllabusConfig } from '../../lib/types'
import { useSittings } from '../../lib/useSittings'
import { Block } from '../../sitting/Block'
import { openScoreForm, openSitting } from '../../sitting/host'
import { Button } from '../../ui/Button'
import { Donut } from '../../ui/Donut'
import { Overlay } from '../../ui/Overlay'
import { notify } from '../../ui/Toast'
import { why } from '../mark/run'
import { handBack } from '../practice/Exports'
import { SyllabusDetail } from './SyllabusPanel'

const DONUT_SIZE = 168
const RECENT = 5

/** The two groups the page is laid out in, side by side while they fit. */
const WIDE = { flex: '2 1 32rem' }
const NARROW = { flex: '1 1 16rem' }

/** Rows that open something. Pulled out by their own padding, so the text
 * lines up with the headings and the hover fill has room around it. */
const ROW =
  '-mx-2 flex w-[calc(100%+var(--spacing)*4)] items-baseline gap-3 rounded-ui px-2 py-1 ' +
  'text-left tabular-nums hover:bg-raised'

/** A column of percentages; the headings above share the width. */
const COLUMN = 'w-14 shrink-0 text-right'

const monthDay = (iso: string) => localDay(iso).slice(5)

/** One figure of the page header, under the ring's in rank. */
function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div className="text-center">
      <div className="text-section font-semibold tabular-nums">{value}</div>
      <div className="text-caption text-muted">{label}</div>
    </div>
  )
}

/** Where things stand: what the whole papers add up to, what is still to be
 * handed back, and what was done last. The app opens on it. */
export function OverviewTab({ navigate }: { navigate: (intent: Intent) => void }) {
  /** Null until read; nothing below the buttons is known before then. */
  const read = useSittings()
  const sittings = useMemo(() => read ?? [], [read])
  const [syllabuses, setSyllabuses] = useState<SyllabusConfig[]>([])
  const [exports, setExports] = useState<ExportRecord[]>([])
  const [open, setOpen] = useState<string | null>(null)
  /** The row the syllabus panel grows out of. */
  const [origin, setOrigin] = useState<DOMRect | null>(null)

  useEffect(() => {
    api()
      .then((a) => a.syllabuses())
      .then(setSyllabuses)
      .catch((err) => notify('bad', `读不了科目：${why(err)}`))
  }, [])

  useEffect(() => {
    if (read === null) return
    let live = true
    api()
      .then((a) => a.exports())
      .then((list) => live && setExports(list))
      .catch((err) => live && notify('bad', `读不了导出记录：${why(err)}`))
    return () => {
      live = false
    }
  }, [read])

  const names = useMemo(
    () => new Map(syllabuses.map((s) => [s.syllabus_id, s.name])),
    [syllabuses],
  )
  const groups = useMemo(() => bySyllabus(sittings), [sittings])
  const total = stats(sittings)
  const waiting = exports.filter((r) => gradedAs(sittings, r.export_id) === null)

  const detail = groups.find(([id]) => id === open)
  // Its last sitting was deleted from the panel over it. Left set, the panel
  // would come back by itself with the syllabus's next score.
  if (open !== null && !detail) setOpen(null)

  return (
    // The padding is the rows' hover fill's: the track this page slides in cuts
    // off whatever reaches past its edge.
    <div className="flex flex-wrap items-start gap-x-8 gap-y-5 px-2">
      <div className="min-w-0" style={WIDE}>
        <div className="flex items-center gap-8 pb-5">
          {total && (
            <>
              <Donut
                tally={tally(sittings)}
                size={DONUT_SIZE}
                // `100.0%` is wider than the hole in the ring.
                value={pct(total.average).replace('100.0', '100')}
                label="平均"
              />
              <Figure value={pct(total.best)} label="最高" />
              <Figure value={String(total.count)} label="次" />
            </>
          )}
          <div className="ml-auto flex gap-2 self-start">
            <Button onClick={() => openScoreForm()}>记分</Button>
            <Button tone="accent" onClick={() => navigate({ tab: 'mark' })}>
              批改
            </Button>
          </div>
        </div>

        {groups.length > 0 && (
          <Block
            title="科目"
            count={groups.length}
            action={
              <div className="flex gap-3 text-caption text-muted">
                {['最近', '最佳', '平均'].map((label) => (
                  <span key={label} className={COLUMN}>
                    {label}
                  </span>
                ))}
              </div>
            }
          >
            <div>
              {groups.map(([id, records]) => {
                // A group holds at least one sitting.
                const marks = stats(records)!
                return (
                  <button
                    key={id}
                    onClick={(e) => {
                      setOrigin(e.currentTarget.getBoundingClientRect())
                      setOpen(id)
                    }}
                    className={ROW}
                  >
                    <span className="shrink-0">{id}</span>
                    <span className="flex min-w-0 flex-1 gap-2 text-caption text-muted">
                      <span className="truncate">{names.get(id)}</span>
                      <span className="shrink-0">{marks.count} 次</span>
                    </span>
                    <span className={COLUMN}>{pct(marks.latest)}</span>
                    <span className={COLUMN}>{pct(marks.best)}</span>
                    <span className={COLUMN}>{pct(marks.average)}</span>
                  </button>
                )
              })}
            </div>
          </Block>
        )}
      </div>

      {(waiting.length > 0 || sittings.length > 0) && (
        <div className="min-w-0" style={NARROW}>
          {waiting.length > 0 && (
            <Block title="未交回的练习" count={waiting.length}>
              <div>
                {waiting.map((r) => (
                  <div key={r.export_id} className="flex items-center gap-3 py-1 tabular-nums">
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{r.title}</div>
                      <div className="text-caption text-muted">
                        {r.question_count} 题 · {monthDay(r.created_at)}
                      </div>
                    </div>
                    <Button onClick={() => handBack(r, navigate)} className="shrink-0">
                      交回批改
                    </Button>
                  </div>
                ))}
              </div>
            </Block>
          )}
          {sittings.length > 0 && (
            <Block title="最近作答">
              <div>
                {/* They arrive the latest done first. */}
                {sittings.slice(0, RECENT).map((s) => (
                  <button
                    key={s.sitting_id}
                    onClick={(e) =>
                      openSitting(s.sitting_id, e.currentTarget.getBoundingClientRect())
                    }
                    className={ROW}
                  >
                    <span className="min-w-0 flex-1 truncate">{s.title}</span>
                    <span className="shrink-0 text-caption text-muted">
                      {s.partial && '部分 · '}
                      {monthDay(s.done_at)}
                    </span>
                    <span className={COLUMN}>{pct(s.percentage)}</span>
                  </button>
                ))}
                <button
                  onClick={() => navigate({ tab: 'manage', view: 'sittings' })}
                  className={`${ROW} text-caption text-muted`}
                >
                  全部
                </button>
              </div>
            </Block>
          )}
        </div>
      )}

      <Overlay open={detail !== undefined} origin={origin} onClose={() => setOpen(null)}>
        {detail && (
          <SyllabusDetail
            syllabusId={detail[0]}
            name={names.get(detail[0]) ?? detail[0]}
            records={detail[1]}
            navigate={(intent) => {
              // The panel covers the content area, and this page outlives the
              // switch by the time it takes to slide away.
              setOpen(null)
              navigate(intent)
            }}
            onClose={() => setOpen(null)}
          />
        )}
      </Overlay>
    </div>
  )
}
