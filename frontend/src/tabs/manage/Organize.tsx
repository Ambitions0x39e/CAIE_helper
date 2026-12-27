import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, ChevronDown, FileText, Send, Trash2 } from 'lucide-react'
import { motion } from 'motion/react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import { useKept } from '../../lib/kept'
import { PAPER_ORDERS, type PaperOrder, groupBySyllabus, subjectGlyph } from '../../lib/papers'
import { ringOffsets } from '../../lib/ring'
import { latestOf, localDay } from '../../lib/sittings'
import type { PaperRecord, Sitting, SyllabusConfig } from '../../lib/types'
import { reloadSittings, useSittings } from '../../lib/useSittings'
import { BackButton } from '../../ui/BackButton'
import { Button } from '../../ui/Button'
import { PaperGlyph } from '../../ui/Glyph'
import { SETTLE_FAST } from '../../ui/motion'
import { Overlay } from '../../ui/Overlay'
import { openPreview } from '../../ui/PdfPreview'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { TextInput } from '../../ui/TextInput'
import { notify } from '../../ui/Toast'
import { QuestionView } from './QuestionView'

const LAYOUTS = [
  { id: 'icons', label: '图标' },
  { id: 'detail', label: '详细信息' },
] as const
type LayoutId = (typeof LAYOUTS)[number]['id']

const ORDERS = [
  { id: 'year', label: '年份' },
  { id: 'component', label: 'Component' },
  { id: 'season', label: '季节' },
] as const satisfies readonly { id: PaperOrder; label: string }[]

/** What one paper can be made to do. The same list whether they are laid out
 * as circles over the icon or as buttons at the end of a row. `from` is the
 * control that was clicked, for an action that opens a panel out of it. */
interface Action {
  key: string
  label: string
  Icon: typeof FileText
  danger?: boolean
  run: (from: DOMRect) => void
}

type Act = (
  fn: (a: Awaited<ReturnType<typeof api>>) => Promise<{ success: boolean; error?: string | null }>,
  ok: string,
) => void

export function Organize({
  papers,
  syllabuses,
  reload,
  intent,
}: {
  papers: PaperRecord[]
  syllabuses: SyllabusConfig[]
  reload: () => void
  /** The palette's last request. A `sub` naming no layout here is ignored, so
   * an intent meant for a sibling view cannot knock this one over. */
  intent?: Intent | null
}) {
  const [layout, setLayout] = useKept<LayoutId>('manage.layout', 'icons')
  const [order, setOrder] = useKept<PaperOrder>('manage.order', 'year')
  const [hideCompleted, setHideCompleted] = useKept('manage.hideCompleted', false)
  const [selected, setSelected] = useState<string | null>(null)
  /** The paper 看题 is open on. Over the detail panel when one is open, so going
   * back from it lands where it was started. */
  const [viewing, setViewing] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [alsoFiles, setAlsoFiles] = useState(false)
  const [mailReady, setMailReady] = useState(false)
  /** The row the detail panel grows out of. */
  const [origin, setOrigin] = useState<DOMRect | null>(null)

  // Keyed on the intent object, not on its contents: asking for 图标视图 a
  // second time after switching away by hand has to take effect again, and
  // the two requests carry the same string.
  useEffect(() => {
    const asked = LAYOUTS.find((l) => l.id === intent?.sub)?.id
    if (asked) setLayout(asked)
  }, [intent, setLayout])

  useEffect(() => {
    api()
      .then((a) => a.mail_ready())
      .then(setMailReady)
      .catch(() => setMailReady(false))
  }, [])

  const names = useMemo(
    () => new Map(syllabuses.map((s) => [s.syllabus_id, s.name])),
    [syllabuses],
  )

  const sittings = useSittings()
  /** Each paper's latest complete sitting, null when it has none. */
  const latest = useMemo(
    () => new Map(papers.map((p) => [p.paper_id, latestOf(sittings ?? [], p.paper_id)])),
    [papers, sittings],
  )

  const shown = useMemo(
    () => (hideCompleted ? papers.filter((p) => !latest.get(p.paper_id)) : papers),
    [papers, latest, hideCompleted],
  )

  const bands = useMemo(() => groupBySyllabus(shown, PAPER_ORDERS[order]), [shown, order])
  /** The 详细信息 rows: the bands laid end to end, so both layouts share one order. */
  const rows = useMemo(() => bands.flatMap(([, list]) => list), [bands])

  /** Which subjects are folded away, by code. */
  const [folded, setFolded] = useKept<ReadonlySet<string>>('manage.folded', new Set())
  const toggleFold = (code: string) =>
    setFolded((prev) => {
      const next = new Set(prev)
      if (!next.delete(code)) next.add(code)
      return next
    })

  const current = shown.find((p) => p.paper_id === selected) ?? null
  const viewed = papers.find((p) => p.paper_id === viewing) ?? null
  const pendingDelete = papers.find((p) => p.paper_id === deleting) ?? null

  const call: Act = (fn, ok) => {
    void (async () => {
      try {
        const result = await fn(await api())
        if (result.success) {
          notify('ok', ok)
          reload()
          void reloadSittings()
        } else {
          notify('bad', result.error ?? '操作失败')
        }
      } catch (err) {
        notify('bad', String(err instanceof Error ? err.message : err))
      }
    })()
  }

  const actionsOf = (p: PaperRecord): Action[] => {
    const acts: Action[] = []
    if (p.qp_path) {
      acts.push({
        key: 'qp',
        label: '打开 QP',
        Icon: FileText,
        run: (from) => openPreview(p.paper_id, 'qp', from),
      })
    }
    if (p.ms_path) {
      acts.push({
        key: 'ms',
        label: '打开 MS',
        Icon: FileText,
        run: (from) => openPreview(p.paper_id, 'ms', from),
      })
    }
    if (p.qp_path) {
      acts.push({
        key: 'view',
        label: '看题',
        Icon: BookOpen,
        run: (from) => {
          if (!selected) setOrigin(from)
          setViewing(p.paper_id)
        },
      })
    }
    if (mailReady && p.qp_path) {
      acts.push({
        key: 'gn',
        label: '发送到 GoodNotes',
        Icon: Send,
        run: () =>
          call(
            (a) => a.send_to_goodnotes(p.paper_id, p.qp_path),
            `已发送 ${p.paper_id}`,
          ),
      })
    }
    acts.push({
      key: 'del',
      label: '删除',
      Icon: Trash2,
      danger: true,
      run: () => {
        setAlsoFiles(false)
        // The confirm sits in the list behind the detail panel, so the panel
        // has to step aside or the question is asked where nobody can see it.
        setSelected(null)
        setDeleting(p.paper_id)
      },
    })
    return acts
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedStrip items={LAYOUTS} value={layout} onChange={setLayout} />
        <div className="ml-auto flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-caption text-muted">
            <input
              type="checkbox"
              checked={hideCompleted}
              onChange={(e) => setHideCompleted(e.target.checked)}
            />
            隐藏已完成
          </label>
          <SegmentedStrip items={ORDERS} value={order} onChange={setOrder} />
        </div>
      </div>

      {/* Floated over the page rather than laid into it: the icon that was
          clicked can be a thousand pixels down the scroll, and a question
          asked at the top of the list is a question nobody answers. */}
      {pendingDelete &&
        createPortal(
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={SETTLE_FAST}
            className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center
                       gap-2 rounded-ui border border-hairline bg-panel p-3 shadow-lg"
          >
            <span className="text-caption text-bad">
              确定删除 {pendingDelete.paper_id}？
            </span>
            <label className="flex items-center gap-1.5 text-caption text-muted">
              <input
                type="checkbox"
                checked={alsoFiles}
                onChange={(e) => setAlsoFiles(e.target.checked)}
              />
              同时删除本地 PDF
            </label>
            <Button
              onClick={() => {
                const id = pendingDelete.paper_id
                setDeleting(null)
                setSelected(null)
                call((a) => a.delete_paper(id, alsoFiles), `已删除 ${id}`)
              }}
            >
              确认删除
            </Button>
            <Button onClick={() => setDeleting(null)}>取消</Button>
          </motion.div>,
          document.body,
        )}

      {shown.length === 0 ? (
        <div className="text-muted">没有匹配的记录。</div>
      ) : layout === 'icons' ? (
        <div className="space-y-5">
          {bands.map(([code, list]) => (
            <section key={code} className="border-t border-hairline pt-4">
              <SubjectHeading
                code={code}
                name={names.get(code)}
                count={list.length}
                folded={folded.has(code)}
                onToggle={() => toggleFold(code)}
              />
              {/* Two motions, one fold: the box's height closes while the
                  icons ride up by their own height inside it. Height alone
                  would eat the row from the bottom; the lift is what makes
                  them go *under* the heading.

                  The icons stay mounted and the box animates between the two
                  heights, rather than being added and removed. A presence
                  wrapper here would hand every motion component below it a
                  context that blocks its own entrance — including the ring of
                  actions inside a cell, which mounts on click, long after the
                  band did. `inert` is what keeps a folded band out of reach
                  of the keyboard now that its icons are still in the tree. */}
              <motion.div
                initial={false}
                animate={{ height: folded.has(code) ? 0 : 'auto' }}
                transition={SETTLE_FAST}
                className="overflow-hidden"
                inert={folded.has(code)}
              >
                <motion.div
                  initial={false}
                  animate={{ y: folded.has(code) ? '-100%' : 0 }}
                  transition={SETTLE_FAST}
                  className="flex flex-wrap gap-x-3 gap-y-5 pt-2"
                >
                  {list.map((p) => (
                    <IconCell
                      key={p.paper_id}
                      paper={p}
                      latest={latest.get(p.paper_id) ?? null}
                      glyph={subjectGlyph(names.get(code))}
                      actions={actionsOf(p)}
                    />
                  ))}
                </motion.div>
              </motion.div>
            </section>
          ))}
        </div>
      ) : (
        <DetailList
          shown={rows}
          latest={latest}
          onSelect={(id, rect) => {
            setOrigin(rect)
            setSelected(id)
          }}
          selected={selected}
          actionsOf={actionsOf}
        />
      )}

      <Overlay
        open={current !== null || viewed !== null}
        origin={origin}
        onClose={() => {
          setSelected(null)
          setViewing(null)
        }}
      >
        {viewed ? (
          <QuestionView paperId={viewed.paper_id} onClose={() => setViewing(null)} />
        ) : (
          current && (
            <PaperDetail
              paper={current}
              latest={latest.get(current.paper_id) ?? null}
              actions={actionsOf(current)}
              onAct={call}
              onClose={() => setSelected(null)}
            />
          )
        )}
      </Overlay>
    </div>
  )
}

/** The heading a subject's icons sit under: its code and name at the left, and
 * the chevron that folds the subject away at the far end. */
function SubjectHeading({
  code,
  name,
  count,
  folded,
  onToggle,
}: {
  code: string
  name?: string
  count: number
  folded: boolean
  onToggle: () => void
}) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="text-section font-semibold tabular-nums">{code}</span>
      {name && <span className="text-caption text-muted">{name}</span>}
      <span className="text-caption text-muted tabular-nums">{count}</span>
      <button
        onClick={onToggle}
        title={folded ? '展开' : '收起'}
        className="ml-auto flex size-5 shrink-0 items-center justify-center self-center rounded-ui
                   text-muted hover:bg-raised hover:text-ink"
      >
        <ChevronDown
          className={`size-4 transition-transform duration-150 ${folded ? 'rotate-180' : ''}`}
          aria-hidden
        />
      </button>
    </div>
  )
}

/** The icon cell's square, and one action circle inside it. */
const CELL = 96
const CIRCLE = 34
/** Centre to centre around the ring. Five at this spacing just fill the square. */
const RING_SPACING = 40

/** One paper as an icon. Clicking the icon turns that same square into a
 * ring of its actions; clicking the square's empty ground turns it
 * back. The square keeps its size across the flip so the grid never reflows. */
function IconCell({
  paper,
  latest,
  glyph,
  actions,
}: {
  paper: PaperRecord
  latest: Sitting | null
  glyph: string
  actions: Action[]
}) {
  const [open, setOpen] = useState(false)
  const done = latest !== null
  const ring = ringOffsets(actions.length, RING_SPACING)

  return (
    <div className="w-29 shrink-0">
      <div
        onClick={() => setOpen(!open)}
        className="flex items-center justify-center"
        style={{ width: CELL, height: CELL, margin: '0 auto' }}
      >
        {open ? (
          // Out of the middle of the square the glyph just left, one after the
          // next — the order they are read in is the order they arrive in.
          <div className="relative size-0">
            {actions.map((a, i) => (
              <motion.button
                key={a.key}
                title={a.label}
                initial={{ x: 0, y: 0, scale: 0.3, opacity: 0 }}
                animate={{ ...ring[i], scale: 1, opacity: 1 }}
                // Short and slightly past 1 at the end of the curve. Circles
                // staggered 30ms apart have to be over almost at once, or the
                // ring reads as several arrivals instead of one.
                transition={{ duration: 0.16, delay: i * 0.03, ease: [0.34, 1.4, 0.64, 1] }}
                onClick={(e) => {
                  e.stopPropagation()
                  setOpen(false)
                  a.run(e.currentTarget.getBoundingClientRect())
                }}
                className={`absolute flex items-center justify-center rounded-full border
                            border-hairline bg-panel hover:bg-raised
                            ${a.danger ? 'text-bad' : 'text-accent'}`}
                style={{
                  width: CIRCLE,
                  height: CIRCLE,
                  left: -CIRCLE / 2,
                  top: -CIRCLE / 2,
                }}
              >
                <a.Icon className="size-4" aria-hidden />
              </motion.button>
            ))}
          </div>
        ) : (
          <PaperGlyph name={glyph} className={`size-15 ${done ? 'text-ok' : 'text-muted'}`} />
        )}
      </div>
      <div className="mt-0.5 text-center text-body tabular-nums">{paper.paper_id}</div>
      {/* The space keeps the line's height, so every cell is as tall. */}
      <div className="text-center text-caption tabular-nums text-ink">
        {latest ? `${Math.round(latest.percentage)}%` : '\u00a0'}
      </div>
    </div>
  )
}

function DetailList({
  shown,
  latest,
  selected,
  onSelect,
  actionsOf,
}: {
  shown: PaperRecord[]
  latest: ReadonlyMap<string, Sitting | null>
  selected: string | null
  onSelect: (id: string, from: DOMRect) => void
  actionsOf: (p: PaperRecord) => Action[]
}) {
  return (
    <div className="overflow-x-auto border-t border-hairline pt-3">
      <table className="w-full border-collapse text-body">
        <thead>
          <tr className="text-caption text-muted">
            <th className="px-2 py-1.5 text-left font-normal">Paper ID</th>
            <th className="px-2 py-1.5 text-left font-normal">分数</th>
            <th className="px-2 py-1.5 text-left font-normal">%</th>
            <th className="px-2 py-1.5 text-left font-normal">日期</th>
            <th aria-label="操作" />
          </tr>
        </thead>
        <tbody>
          {shown.map((p) => {
            const last = latest.get(p.paper_id)
            return (
              <tr
                key={p.paper_id}
                onClick={(e) => onSelect(p.paper_id, e.currentTarget.getBoundingClientRect())}
                className={`group cursor-default hover:bg-raised
                            ${selected === p.paper_id ? 'bg-raised' : ''}`}
              >
                <td className="px-2 py-1 tabular-nums">{p.paper_id}</td>
                <td className="px-2 py-1 tabular-nums">
                  {last && `${last.score_raw}/${last.score_total}`}
                </td>
                <td className="px-2 py-1 tabular-nums">
                  {last && `${last.percentage.toFixed(1)}%`}
                </td>
                <td className="px-2 py-1 text-caption text-muted tabular-nums">
                  {last && localDay(last.done_at)}
                </td>
                <td className="px-2 py-1">
                  <div className="flex justify-end opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                    {actionsOf(p).map((a) => (
                      <button
                        key={a.key}
                        title={a.label}
                        onClick={(e) => {
                          e.stopPropagation()
                          a.run(e.currentTarget.getBoundingClientRect())
                        }}
                        className={`flex size-7 items-center justify-center rounded-ui
                                    hover:bg-hairline ${a.danger ? 'text-bad' : 'text-accent'}`}
                      >
                        <a.Icon className="size-4" aria-hidden />
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** One paper, filling the content area: what is on record, what can be done
 * with it, and the score form a row has no room for. */
function PaperDetail({
  paper,
  latest,
  actions,
  onAct,
  onClose,
}: {
  paper: PaperRecord
  latest: Sitting | null
  actions: Action[]
  onAct: Act
  onClose: () => void
}) {
  // Empty rather than filled from the last sitting, and `raw` cleared once
  // recorded: every submit adds a sitting, so a second click must not repeat one.
  const [raw, setRaw] = useState('')
  const [total, setTotal] = useState('')
  const [saving, setSaving] = useState(false)

  const files: [string, string][] = [
    ['QP', paper.qp_path || '—'],
    ['MS', paper.ms_path || '—'],
  ]

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <BackButton onClick={onClose} />
        <span className="text-section font-semibold tabular-nums">{paper.paper_id}</span>
        <div className="ml-auto flex gap-2">
          {actions.map((a) => (
            <Button
              key={a.key}
              onClick={(e) => a.run(e.currentTarget.getBoundingClientRect())}
              className={a.danger ? 'text-bad' : ''}
            >
              {a.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
        {latest && (
          <>
            <span className="text-title font-semibold">
              {latest.score_raw}/{latest.score_total}
            </span>
            <span className="text-section font-semibold">{latest.percentage.toFixed(1)}%</span>
          </>
        )}
        <span className="text-caption text-muted">
          GoodNotes {paper.sent_to_gn ? '已发送' : '未发送'}
        </span>
      </div>

      <div className="flex flex-wrap items-end gap-2 border-t border-hairline pt-5">
        <label className="text-caption text-muted">
          得分
          <TextInput
            value={raw}
            onChange={setRaw}
            inputMode="decimal"
            className="ml-2 w-20"
          />
        </label>
        <label className="text-caption text-muted">
          满分
          <TextInput
            value={total}
            onChange={setTotal}
            inputMode="decimal"
            className="ml-2 w-20"
          />
        </label>
        <Button
          tone="accent"
          disabled={!raw || !total || saving}
          onClick={() => {
            setSaving(true)
            onAct(async (a) => {
              try {
                const today = localDay(new Date().toISOString())
                const r = await a.record_score(
                  paper.paper_id, Number(raw), Number(total), today,
                )
                if (r.success) setRaw('')
                return r
              } finally {
                setSaving(false)
              }
            }, '分数已记录')
          }}
        >
          提交分数
        </Button>
      </div>

      <div className="space-y-1.5 border-t border-hairline pt-5">
        {files.map(([label, value]) => (
          <div key={label} className="flex items-baseline gap-3">
            <span className="shrink-0">{label}</span>
            <span className="selectable min-w-0 break-all text-caption text-muted">{value}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
