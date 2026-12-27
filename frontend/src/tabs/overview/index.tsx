import { Hash, Pencil, X } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import { type Intent, read as stored, write } from '../../lib/commands'
import { keep } from '../../lib/kept'
import { lostByTopic } from '../../lib/mistakes'
import { syllabusIdOf } from '../../lib/papers'
import { bySyllabus, gradedAs, latestOf, localDay, pct, stats } from '../../lib/sittings'
import type { ExportRecord, MistakeRecord, PaperRecord, SyllabusConfig } from '../../lib/types'
import { useSittings } from '../../lib/useSittings'
import { openScoreForm, openSitting } from '../../sitting/host'
import { Button } from '../../ui/Button'
import { Overlay } from '../../ui/Overlay'
import { openPreview } from '../../ui/PdfPreview'
import { notify } from '../../ui/Toast'
import { why } from '../mark/run'
import { handBack } from '../practice/Exports'
import { SyllabusDetail } from './SyllabusPanel'

/** How many rows a list on this page gets. */
const ROWS = 4
/** The exports kept off this page, by id. 练习 › 导出记录 lists them all. */
const HIDDEN_KEY = 'cie.overview.hiddenExports'

/** The two columns under the header, side by side while they fit. */
const WIDE = { flex: '2 1 32rem' }
const NARROW = { flex: '1 1 18rem' }

/** A line of a list, ruled off from the one above. The hover fill reaches past
 * the text on both sides, so the text itself stays on the page's edge. */
const LINE = 'relative isolate flex w-full items-center border-t border-hairline text-left tabular-nums'
const ROW =
  `${LINE} h-10 gap-4 before:absolute before:-inset-x-3 before:inset-y-0 before:-z-10 ` +
  'before:rounded-ui before:transition-colors enabled:hover:before:bg-raised'

/** A column of figures; the headings above share the width. */
const COLUMN = 'w-14 shrink-0 text-right'

/** The two ways a score gets in. */
const ACTION = 'flex h-11 items-center gap-2 px-5! text-subhead! font-medium'

const monthDay = (iso: string) => localDay(iso).slice(5)

function Section({
  title,
  count,
  action,
  children,
}: {
  title: string
  count?: number
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section>
      <div className="flex h-8 items-baseline gap-2">
        <h2 className="text-subhead font-semibold">{title}</h2>
        {count !== undefined && (
          <span className="text-caption text-faint tabular-nums">{count}</span>
        )}
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  )
}

function More({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} className="text-caption text-muted hover:text-ink">
      全部
    </button>
  )
}

/** One figure beside the average, under it in rank. */
function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <div className="text-caption text-muted">{label}</div>
      <div className="mt-1 text-title font-medium tabular-nums">{value}</div>
    </div>
  )
}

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
  /** Without the level in brackets: the code beside it already says which. */
  const subject = (id: string) => names.get(id)?.replace(/\s*\(.*\)$/, '')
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
    <div className="mx-auto max-w-[88rem]">
      <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-6 pb-7">
        {total && (
          <div className="flex flex-wrap items-end gap-x-12 gap-y-4">
            <div>
              <div className="text-caption text-muted">平均</div>
              <div className="mt-2 flex items-baseline font-medium tabular-nums">
                <span className="text-[76px] leading-[0.8] tracking-[-0.045em]">
                  {total.average.toFixed(1)}
                </span>
                <span className="ml-1.5 text-title text-muted">%</span>
              </div>
            </div>
            <Figure label="最近" value={pct(total.latest)} />
            <Figure label="最高" value={pct(total.best)} />
            <Figure label="整卷" value={String(total.count)} />
          </div>
        )}
        <div className="flex gap-2.5">
          <Button tone="accent" onClick={() => navigate({ tab: 'mark' })} className={ACTION}>
            <Pencil className="size-4" aria-hidden />
            批改答卷
          </Button>
          <Button onClick={() => openScoreForm()} className={ACTION}>
            <Hash className="size-4" aria-hidden />
            手动记分
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-start gap-x-14 gap-y-8 border-t border-hairline-strong pt-6">
        {(groups.length > 0 || losses.length > 0 || undone.length > 0) && (
          <div className="min-w-0 space-y-8" style={WIDE}>
            {groups.length > 0 && (
              <Section
                title="科目"
                action={
                  <div className="flex gap-4 text-caption text-muted">
                    {['整卷', '最近', '最高', '平均'].map((label) => (
                      <span key={label} className={COLUMN}>
                        {label}
                      </span>
                    ))}
                  </div>
                }
              >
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
                      <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
                        <span className="truncate text-subhead">{subject(id) ?? id}</span>
                        {names.has(id) && (
                          <span className="shrink-0 text-caption text-faint">{id}</span>
                        )}
                      </span>
                      <span className={`${COLUMN} text-muted`}>{marks.count}</span>
                      <span className={`${COLUMN} text-muted`}>{pct(marks.latest)}</span>
                      <span className={`${COLUMN} text-muted`}>{pct(marks.best)}</span>
                      <span className={`${COLUMN} font-semibold`}>{pct(marks.average)}</span>
                    </button>
                  )
                })}
              </Section>
            )}

            <div className="flex flex-wrap gap-x-14 gap-y-8 empty:hidden">
              {losses.length > 0 && (
                <div className="min-w-0 flex-[1_1_16rem]">
                  <Section title="丢分最多">
                    {losses.map((t) => (
                      <button
                        key={t.key}
                        onClick={() =>
                          navigate({ tab: 'practice', view: 'mistakes', sub: 'topic', param: t.key })
                        }
                        className={ROW}
                      >
                        <span className="min-w-0 flex-1 truncate">{t.name}</span>
                        <span className="shrink-0 text-caption text-faint">{t.subject}</span>
                        <span className="w-9 shrink-0 text-right">{t.lost} 分</span>
                      </button>
                    ))}
                  </Section>
                </div>
              )}
              {undone.length > 0 && (
                <div className="min-w-0 flex-[1_1_16rem]">
                  <Section
                    title="未完成的卷子"
                    count={undone.length}
                    action={
                      <More
                        onClick={() => {
                          keep('manage.hideCompleted', true)
                          navigate({ tab: 'manage', view: 'papers' })
                        }}
                      />
                    }
                  >
                    {undone.slice(0, ROWS).map((p) => (
                      <button
                        key={p.paper_id}
                        onClick={(e) =>
                          openPreview(p.paper_id, 'qp', e.currentTarget.getBoundingClientRect())
                        }
                        disabled={!p.qp_path}
                        className={ROW}
                      >
                        <span className="shrink-0">{p.paper_id}</span>
                        <span className="min-w-0 flex-1 truncate text-right text-caption text-faint">
                          {subject(syllabusIdOf(p.paper_id))}
                        </span>
                      </button>
                    ))}
                  </Section>
                </div>
              )}
            </div>
          </div>
        )}

        {(waiting.length > 0 || sittings.length > 0) && (
          <div className="min-w-0 space-y-8" style={NARROW}>
            {waiting.length > 0 && (
              <Section title="未交回的练习" count={waiting.length}>
                {waiting.map((r) => (
                  <div key={r.export_id} className={`${LINE} gap-1 py-2`}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{r.title}</div>
                      <div className="text-caption text-muted">
                        {r.question_count} 题，{monthDay(r.created_at)}
                      </div>
                    </div>
                    <button
                      onClick={() => handBack(r, navigate)}
                      className="shrink-0 rounded-ui px-2.5 py-1 font-medium text-accent hover:bg-raised"
                    >
                      交回批改
                    </button>
                    <button
                      onClick={() => hide(r.export_id)}
                      aria-label="隐藏"
                      title="隐藏"
                      className="-mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-ui
                                 text-faint hover:bg-raised hover:text-ink"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </div>
                ))}
              </Section>
            )}
            {sittings.length > 0 && (
              <Section
                title="最近作答"
                action={<More onClick={() => navigate({ tab: 'manage', view: 'sittings' })} />}
              >
                {/* They arrive the latest done first. */}
                {sittings.slice(0, ROWS).map((s) => (
                  <button
                    key={s.sitting_id}
                    onClick={(e) =>
                      openSitting(s.sitting_id, e.currentTarget.getBoundingClientRect())
                    }
                    className={ROW}
                  >
                    <span className="min-w-0 flex-1 truncate">{s.title}</span>
                    <span className="shrink-0 text-caption text-muted">
                      {s.partial && '部分，'}
                      {monthDay(s.done_at)}
                    </span>
                    <span className={COLUMN}>{pct(s.percentage)}</span>
                  </button>
                ))}
              </Section>
            )}
          </div>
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
