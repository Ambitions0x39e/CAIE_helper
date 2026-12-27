import { Hash, Pencil, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import { type Intent, read as stored, write } from '../../lib/commands'
import { keep } from '../../lib/kept'
import { lostByTopic } from '../../lib/mistakes'
import { syllabusIdOf } from '../../lib/papers'
import { bySyllabus, gradedAs, latestOf, localDay, pct, stats, tally, whole } from '../../lib/sittings'
import type { ExportRecord, MistakeRecord, PaperRecord, SyllabusConfig } from '../../lib/types'
import { useSittings } from '../../lib/useSittings'
import { Block } from '../../sitting/Block'
import { openScoreForm, openSitting } from '../../sitting/host'
import { Button } from '../../ui/Button'
import { Donut } from '../../ui/Donut'
import { Overlay } from '../../ui/Overlay'
import { openPreview } from '../../ui/PdfPreview'
import { notify } from '../../ui/Toast'
import { why } from '../mark/run'
import { handBack } from '../practice/Exports'
import { Dots } from './Dots'
import { SyllabusDetail } from './SyllabusPanel'

const DONUT_SIZE = 144
/** How many rows a list on this page gets. */
const ROWS = 5
/** The exports kept off this page, by id. 练习 › 导出记录 lists them all. */
const HIDDEN_KEY = 'cie.overview.hiddenExports'

/** The two groups the page is laid out in, side by side while they fit. */
const WIDE = { flex: '2 1 32rem' }
const NARROW = { flex: '1 1 16rem' }

/** Rows that open something. Pulled out by their own padding, so the text
 * lines up with the headings and the hover fill has room around it. */
const ROW =
  '-mx-2 flex w-[calc(100%+var(--spacing)*4)] gap-3 rounded-ui px-2 py-1 ' +
  'text-left tabular-nums hover:bg-raised'

/** A column of percentages; the headings above share the width. */
const COLUMN = 'w-14 shrink-0 text-right'

const monthDay = (iso: string) => localDay(iso).slice(5)

/** One figure of the page header, under the ring's in rank. */
function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <div className="text-title font-semibold tabular-nums">{value}</div>
      <div className="text-caption text-muted">{label}</div>
    </div>
  )
}

/** The two ways a score gets in, at the size of what the page is for. */
const ACTION = 'flex h-14 w-full items-center justify-center gap-2.5 text-section! font-semibold'

/** Where things stand: what the whole papers add up to, where the marks go,
 * what is still to be done or handed back, and what was done last. The app
 * opens on it. */
export function OverviewTab({ navigate }: { navigate: (intent: Intent) => void }) {
  /** Null until read; nothing below the buttons is known before then. */
  const read = useSittings()
  const sittings = useMemo(() => read ?? [], [read])
  const [syllabuses, setSyllabuses] = useState<SyllabusConfig[]>([])
  const [exports, setExports] = useState<ExportRecord[]>([])
  const [papers, setPapers] = useState<PaperRecord[]>([])
  const [mistakes, setMistakes] = useState<MistakeRecord[]>([])
  const [hidden, setHidden] = useState(() => stored<string[]>(HIDDEN_KEY, []))
  const [open, setOpen] = useState<string | null>(null)
  /** The row the syllabus panel grows out of. */
  const [origin, setOrigin] = useState<DOMRect | null>(null)

  useEffect(() => {
    api()
      .then((a) => a.syllabuses())
      .then(setSyllabuses)
      .catch((err) => notify('bad', `读不了科目：${why(err)}`))
    api()
      .then((a) => a.papers())
      .then(setPapers)
      .catch((err) => notify('bad', `读不了卷子：${why(err)}`))
  }, [])

  useEffect(() => {
    if (read === null) return
    let live = true
    api()
      .then((a) => a.exports())
      .then((list) => live && setExports(list))
      .catch((err) => live && notify('bad', `读不了导出记录：${why(err)}`))
    api()
      .then((a) => a.mistakes())
      .then((list) => live && setMistakes(list))
      .catch((err) => live && notify('bad', `读不了错题：${why(err)}`))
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
  const waiting = exports.filter(
    (r) => gradedAs(sittings, r.export_id) === null && !hidden.includes(r.export_id),
  )
  const losses = useMemo(() => lostByTopic(mistakes).slice(0, ROWS), [mistakes])
  /** The last downloaded first. Nothing until the sittings say which are done. */
  const undone = useMemo(
    () => (read ? papers.filter((p) => !latestOf(read, p.paper_id)).reverse() : []),
    [papers, read],
  )
  /** The bottom of every subject's dots, at a round ten. */
  const floor = useMemo(
    () => Math.floor(Math.min(90, ...whole(sittings).map((s) => s.percentage)) / 10) * 10,
    [sittings],
  )

  const hide = (id: string) => {
    const next = [...hidden, id]
    write(HIDDEN_KEY, next)
    setHidden(next)
  }

  const detail = groups.find(([id]) => id === open)
  // Its last sitting was deleted from the panel over it. Left set, the panel
  // would come back by itself with the syllabus's next score.
  if (open !== null && !detail) setOpen(null)

  return (
    // Reversed, so once the two no longer fit side by side the one with the
    // buttons is on top. The cross axis is reversed with it: `end` is the top.
    <div className="flex flex-wrap-reverse items-end gap-x-10 gap-y-5">
      <div className="min-w-0" style={WIDE}>
        {total && (
          <div className="flex flex-wrap items-center gap-x-12 gap-y-4 pb-6">
            <Donut
              tally={tally(sittings)}
              size={DONUT_SIZE}
              // `100.0%` is wider than the hole in the ring.
              value={pct(total.average).replace('100.0', '100')}
              label="平均"
            />
            <Figure value={pct(total.latest)} label="最近" />
            <Figure value={pct(total.best)} label="最高" />
            <Figure value={String(total.count)} label="次" />
          </div>
        )}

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
                    className={`${ROW} items-center`}
                  >
                    <span className="shrink-0 font-semibold">{id}</span>
                    <span className="flex min-w-0 flex-1 gap-2 text-caption text-muted">
                      <span className="truncate">{names.get(id)}</span>
                      <span className="shrink-0">{marks.count} 次</span>
                    </span>
                    {/* Held to its right end, so what does not fit is the oldest. */}
                    <span className="flex max-w-1/2 min-w-0 justify-end overflow-hidden">
                      <Dots records={records} floor={floor} />
                    </span>
                    <span className={`${COLUMN} font-semibold`}>{pct(marks.latest)}</span>
                    <span className={`${COLUMN} text-muted`}>{pct(marks.best)}</span>
                    <span className={`${COLUMN} text-muted`}>{pct(marks.average)}</span>
                  </button>
                )
              })}
            </div>
          </Block>
        )}

        <div className="flex flex-wrap gap-x-10 border-t border-hairline pt-5 first:border-t-0 first:pt-0">
          {losses.length > 0 && (
            <div className="min-w-0 flex-[1_1_16rem]">
              <Block title="丢分最多">
                <div>
                  {losses.map((t) => (
                    <button
                      key={t.key}
                      onClick={() =>
                        navigate({ tab: 'practice', view: 'mistakes', sub: 'topic', param: t.key })
                      }
                      className={`${ROW} items-center`}
                    >
                      <span className="shrink-0 text-caption text-muted">{t.subject}</span>
                      <span className="min-w-0 flex-1 truncate">{t.name}</span>
                      <span className="w-16 shrink-0">
                        <span
                          className="block h-1.5 rounded-full bg-bad"
                          style={{ width: `${(t.lost / losses[0].lost) * 100}%` }}
                        />
                      </span>
                      <span className="w-10 shrink-0 text-right">{t.lost} 分</span>
                    </button>
                  ))}
                </div>
              </Block>
            </div>
          )}
          {undone.length > 0 && (
            <div className="min-w-0 flex-[1_1_16rem]">
              <Block
                title="未完成的卷子"
                count={undone.length}
                action={
                  <button
                    onClick={() => {
                      keep('manage.hideCompleted', true)
                      navigate({ tab: 'manage', view: 'papers' })
                    }}
                    className="text-caption text-muted hover:text-ink"
                  >
                    全部
                  </button>
                }
              >
                <div>
                  {undone.slice(0, ROWS).map((p) => (
                    <button
                      key={p.paper_id}
                      onClick={(e) =>
                        openPreview(p.paper_id, 'qp', e.currentTarget.getBoundingClientRect())
                      }
                      disabled={!p.qp_path}
                      className={`${ROW} items-baseline`}
                    >
                      <span className="shrink-0">{p.paper_id}</span>
                      <span className="min-w-0 flex-1 truncate text-right text-caption text-muted">
                        {names.get(syllabusIdOf(p.paper_id))}
                      </span>
                    </button>
                  ))}
                </div>
              </Block>
            </div>
          )}
        </div>
      </div>

      <div className="min-w-0" style={NARROW}>
        <div className="max-w-md space-y-2.5 pb-6">
          <Button tone="accent" onClick={() => navigate({ tab: 'mark' })} className={ACTION}>
            <Pencil className="size-5" aria-hidden />
            批改答卷
          </Button>
          <Button onClick={() => openScoreForm()} className={ACTION}>
            <Hash className="size-5" aria-hidden />
            手动记分
          </Button>
        </div>

        {waiting.length > 0 && (
          <Block title="未交回的练习" count={waiting.length}>
            <div>
              {waiting.map((r) => (
                <div key={r.export_id} className="flex items-center gap-2 py-1 tabular-nums">
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{r.title}</div>
                    <div className="text-caption text-muted">
                      {r.question_count} 题 · {monthDay(r.created_at)}
                    </div>
                  </div>
                  <Button onClick={() => handBack(r, navigate)} className="shrink-0">
                    交回批改
                  </Button>
                  <button
                    onClick={() => hide(r.export_id)}
                    aria-label="隐藏"
                    title="隐藏"
                    className="flex size-7 shrink-0 items-center justify-center rounded-ui
                               text-muted hover:bg-raised hover:text-ink"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </div>
              ))}
            </div>
          </Block>
        )}
        {sittings.length > 0 && (
          <Block
            title="最近作答"
            action={
              <button
                onClick={() => navigate({ tab: 'manage', view: 'sittings' })}
                className="text-caption text-muted hover:text-ink"
              >
                全部
              </button>
            }
          >
            <div>
              {/* They arrive the latest done first. */}
              {sittings.slice(0, ROWS).map((s) => (
                <button
                  key={s.sitting_id}
                  onClick={(e) =>
                    openSitting(s.sitting_id, e.currentTarget.getBoundingClientRect())
                  }
                  className={`${ROW} items-baseline`}
                >
                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                  <span className="shrink-0 text-caption text-muted">
                    {s.partial && '部分 · '}
                    {monthDay(s.done_at)}
                  </span>
                  <span className={COLUMN}>{pct(s.percentage)}</span>
                </button>
              ))}
            </div>
          </Block>
        )}
      </div>

      <Overlay open={detail !== undefined} origin={origin} onClose={() => setOpen(null)}>
        {detail && (
          <SyllabusDetail
            syllabusId={detail[0]}
            name={names.get(detail[0]) ?? detail[0]}
            records={detail[1]}
            navigate={navigate}
            onClose={() => setOpen(null)}
          />
        )}
      </Overlay>
    </div>
  )
}
