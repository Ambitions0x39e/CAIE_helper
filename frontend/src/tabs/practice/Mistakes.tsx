import { ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import { UNCLASSIFIED, topicKey } from '../../lib/mistakes'
import { mainQuestion, syllabusIdOf } from '../../lib/papers'
import type { MistakeRecord } from '../../lib/types'
import { notify } from '../../ui/Toast'
import { Button } from '../../ui/Button'
import { Overlay } from '../../ui/Overlay'
import { ROW } from '../../ui/row'
import { Section } from '../../ui/Section'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { Select } from '../../ui/Select'
import { QuestionView } from '../manage/QuestionView'
import { why } from '../mark/run'

const VIEWS = [
  { id: 'paper', label: '按卷' },
  { id: 'topic', label: '按 topic' },
] as const
type ViewId = (typeof VIEWS)[number]['id']

/** Stands in for "no topic" in the picker. A dropdown option cannot carry an
 * empty value — that is the value a listbox uses to mean *nothing is chosen*,
 * which is a different thing from having chosen 未分类. */
const NONE = '__none__'

/** Re-file one mistake under a different topic.
 *
 * The options come from the same paper→topics mapping the grader was given, so
 * a hand-picked tag reads identically to one the model produced. A paper whose
 * syllabus has no topics (a practical, say) gets no picker rather than an empty
 * one — `topics_for` returns null, not `{}`, for exactly that case.
 */
function TopicPicker({
  record,
  onDone,
}: {
  record: MistakeRecord
  onDone: () => void
}) {
  /** undefined until the answer arrives; null is a paper with no topics. */
  const [topics, setTopics] = useState<Record<string, string> | null>()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    api()
      .then((a) => a.topics_for(record.paper_id))
      .then(setTopics)
      .catch(() => setTopics(null))
  }, [open, record.paper_id])

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="text-left text-muted hover:text-ink"
      >
        {record.topic_name ?? UNCLASSIFIED}
      </button>
    )
  }

  if (topics === undefined) return null
  if (topics === null) {
    return <span className="text-caption text-faint">这份卷子没有 topic 列表</span>
  }

  return (
    <Select
      defaultOpen
      onOpenChange={(open) => !open && setOpen(false)}
      value={record.topic_id ?? NONE}
      onChange={async (value) => {
        setOpen(false)
        try {
          const r = await (await api()).retag_mistake(
            record.paper_id,
            record.question_id,
            value === NONE ? null : value,
          )
          if (!r.success) notify('bad', r.error ?? '保存失败')
        } catch (err) {
          notify('bad', `保存失败：${why(err)}`)
        }
        // A refused change can still have written part of it.
        onDone()
      }}
      options={[
        { value: NONE, label: UNCLASSIFIED },
        ...Object.entries(topics).map(([id, name]) => ({ value: id, label: name })),
      ]}
    />
  )
}

export function Mistakes({ intent }: { intent?: Intent | null }) {
  const [records, setRecords] = useState<MistakeRecord[] | null>(null)
  /** Why the last read failed; '' once one succeeds. */
  const [unread, setUnread] = useState('')
  const [view, setView] = useState<ViewId>('paper')
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set())
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())
  /** Ticked rows, as positions in `records`, which is how exporting names them.
   * Paper+question is not a key: each sitting of a paper has its own row. */
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())
  /** The papers 看题 can open: lowercased id → the id the library has it under,
   * which can be in capitals. */
  const [papers, setPapers] = useState<ReadonlyMap<string, string>>(new Map())
  /** The question 看题 is open on. */
  const [viewing, setViewing] = useState<{ paperId: string; question: string } | null>(null)
  /** The button the 看题 panel grows out of. */
  const [origin, setOrigin] = useState<DOMRect | null>(null)

  const load = () =>
    api()
      .then((a) => a.mistakes())
      .then((list) => {
        setRecords(list)
        setUnread('')
      })
      .catch((err) => {
        const said = `读不了错题：${why(err)}`
        setUnread(said)
        // The list from the last read stays up, so this has no place on the page.
        if (records) notify('bad', said)
      })

  useEffect(() => {
    load()
    let live = true
    api()
      .then((a) => a.papers())
      .then((list) => {
        if (!live) return
        const openable = list.filter((p) => p.qp_path)
        setPapers(new Map(openable.map((p) => [p.paper_id.toLowerCase(), p.paper_id])))
      })
      .catch((err) => live && notify('bad', `读不了卷子：${why(err)}`))
    return () => {
      live = false
    }
  }, [])

  // Arriving from the palette: `sub` picks the grouping, `param` is a topic
  // key, which is exactly what `keys` filters by. Keyed on the intent object
  // so the same jump asked for twice lands twice.
  useEffect(() => {
    if (!intent) return
    // It covers the list the request is about.
    setViewing(null)
    const asked = VIEWS.find((v) => v.id === intent.sub)?.id
    if (asked) setView(asked)
    if (intent.param !== undefined) setKeys(new Set([intent.param]))
  }, [intent])

  /** Every topic present by its key, sorted, with 未分类 last — it is a leftover
   * bucket rather than a topic, so it sits at the end instead of wherever
   * collation would put it. */
  const topics = useMemo(() => {
    const seen = new Map<string, { subject: string; name: string; count: number }>()
    for (const r of records ?? []) {
      const key = topicKey(r)
      seen.set(key, {
        subject: syllabusIdOf(r.paper_id),
        name: r.topic_name || UNCLASSIFIED,
        count: (seen.get(key)?.count ?? 0) + 1,
      })
    }
    return [...seen].sort(([a], [b]) => {
      const au = a.endsWith(UNCLASSIFIED)
      const bu = b.endsWith(UNCLASSIFIED)
      if (au !== bu) return au ? 1 : -1
      return a.localeCompare(b)
    })
  }, [records])

  /** An empty selection means "no filter", not "show nothing". Rows travel as
   * their store position so a checkbox stays bound to one row through every
   * regrouping. */
  const filtered = useMemo(() => {
    const all = (records ?? []).map((r, i) => [i, r] as const)
    return keys.size === 0 ? all : all.filter(([, r]) => keys.has(topicKey(r)))
  }, [records, keys])

  /** Groups in first-seen order, which is the store's own. */
  const groups = useMemo(() => {
    const out = new Map<string, (readonly [number, MistakeRecord])[]>()
    for (const entry of filtered) {
      const k = view === 'paper' ? entry[1].paper_id : topicKey(entry[1])
      out.set(k, [...(out.get(k) ?? []), entry])
    }
    return [...out.entries()]
  }, [filtered, view])

  const toggleKey = (k: string) => {
    const next = new Set(keys)
    if (!next.delete(k)) next.add(k)
    setKeys(next)
  }

  const toggleGroup = (k: string) => {
    const next = new Set(openGroups)
    if (!next.delete(k)) next.add(k)
    setOpenGroups(next)
  }

  const toggleRow = (i: number) => {
    const next = new Set(picked)
    if (!next.delete(i)) next.add(i)
    setPicked(next)
  }

  const setGroup = (indices: number[], on: boolean) => {
    const next = new Set(picked)
    for (const i of indices) {
      if (on) next.add(i)
      else next.delete(i)
    }
    setPicked(next)
  }

  /** Every export takes the same selection and reports the same three ways. */
  const runExport = async (
    call: (indices: number[]) => Promise<{
      success: boolean
      cancelled?: boolean
      error?: string | null
      path?: string
      warnings?: string[]
    }>,
  ) => {
    const r = await call([...picked])
    if (r.cancelled) return
    if (!r.success) {
      notify('bad', r.error ?? '导出失败')
      return
    }
    const warned = r.warnings ?? []
    notify(
      warned.length ? 'warn' : 'ok',
      warned.length
        ? `已导出 → ${r.path}；${warned.length} 题没导出：${warned.join('；')}`
        : `已导出 → ${r.path}`,
    )
  }

  if (records === null) {
    return unread ? (
      <div className="text-caption text-bad">{unread}</div>
    ) : (
      <div className="text-caption text-muted">读取中…</div>
    )
  }

  if (records.length === 0) {
    return <div className="text-caption text-muted">还没有错题。</div>
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedStrip items={VIEWS} value={view} onChange={setView} />
        <span className="ml-auto text-caption text-muted tabular-nums">
          {picked.size > 0 && `已选 ${picked.size} 题`}
        </span>
        <Button onClick={() => runExport((i) => api().then((a) => a.export_mistakes_csv(i)))}>
          导出 CSV
        </Button>
        <Button
          onClick={() => runExport((i) => api().then((a) => a.export_mistakes_answers(i)))}
        >
          导出答案
        </Button>
        <Button
          tone="accent"
          onClick={() => runExport((i) => api().then((a) => a.export_mistakes_pdf(i)))}
        >
          导出 PDF
        </Button>
      </div>

      <div className="flex items-start gap-x-14">
        <div className="min-w-0 flex-1">
          <Section title="错题" count={filtered.length}>
            {groups.map(([key, rows]) => {
              const lost = rows.reduce((s, [, r]) => s + (r.max_score - r.score), 0)
              const open = openGroups.has(key)
              const indices = rows.map(([i]) => i)
              const allPicked = indices.every((i) => picked.has(i))
              return (
                <div key={key}>
                  <div className={ROW}>
                    <input
                      type="checkbox"
                      checked={allPicked}
                      onChange={(e) => setGroup(indices, e.target.checked)}
                      aria-label="全选这一组"
                    />
                    <button
                      onClick={() => toggleGroup(key)}
                      aria-expanded={open}
                      className="flex h-full min-w-0 flex-1 items-center gap-4 text-left"
                    >
                      <span className="min-w-0 flex-1 truncate">{key}</span>
                      <span className="shrink-0 text-caption text-muted">{rows.length} 题</span>
                      <span className="w-16 shrink-0 text-right">丢 {lost} 分</span>
                      <ChevronRight
                        className={`size-4 shrink-0 text-faint transition-transform duration-150 ${
                          open ? 'rotate-90' : ''
                        }`}
                        aria-hidden
                      />
                    </button>
                  </div>
                  {open && (
                    <div className="pb-4 pl-6">
                      <table className="w-full border-collapse text-body">
                        <thead className="sr-only">
                          <tr>
                            <th />
                            <th>题号</th>
                            <th>得分</th>
                            <th>{view === 'paper' ? 'Topic' : '卷号'}</th>
                            <th>评语</th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map(([i, r]) => {
                            const paperId = papers.get(r.paper_id.toLowerCase())
                            return (
                              <tr key={i} className="group align-baseline hover:bg-raised">
                                <td className="w-8 px-2 py-1.5">
                                  <input
                                    type="checkbox"
                                    checked={picked.has(i)}
                                    onChange={() => toggleRow(i)}
                                  />
                                </td>
                                <td className="min-w-14 whitespace-nowrap px-2 py-1.5 tabular-nums">
                                  {r.question_id}
                                </td>
                                <td className="min-w-14 whitespace-nowrap px-2 py-1.5 tabular-nums">
                                  {r.score}/{r.max_score}
                                </td>
                                <td className="min-w-50 px-2 py-1.5 text-caption text-muted">
                                  {view === 'paper' ? (
                                    <TopicPicker record={r} onDone={load} />
                                  ) : (
                                    r.paper_id
                                  )}
                                </td>
                                <td className="selectable w-full px-2 py-1.5 text-caption text-muted">
                                  {r.comment}
                                </td>
                                <td className="whitespace-nowrap px-2 py-1.5">
                                  {paperId && (
                                    <button
                                      onClick={(e) => {
                                        setOrigin(e.currentTarget.getBoundingClientRect())
                                        setViewing({ paperId, question: mainQuestion(r.question_id) })
                                      }}
                                      className="text-caption text-accent opacity-0
                                                 group-focus-within:opacity-100 group-hover:opacity-100"
                                    >
                                      看题
                                    </button>
                                  )}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )
            })}
          </Section>
        </div>

        {topics.length > 1 && (
          <div className="w-72 shrink-0">
            <Section
              title="Topic"
              action={
                keys.size > 0 && (
                  <button
                    onClick={() => setKeys(new Set())}
                    className="text-caption text-muted hover:text-ink"
                  >
                    清除筛选
                  </button>
                )
              }
            >
              {topics.map(([key, t]) => {
                const on = keys.has(key)
                return (
                  <button
                    key={key}
                    onClick={() => toggleKey(key)}
                    aria-pressed={on}
                    className={`${ROW} ${on ? 'font-medium text-accent' : keys.size > 0 ? 'text-muted' : ''}`}
                  >
                    <span className="min-w-0 flex-1 truncate">{t.name}</span>
                    <span className="shrink-0 text-caption text-faint">{t.subject}</span>
                    <span className="w-5 shrink-0 text-right">{t.count}</span>
                  </button>
                )
              })}
            </Section>
          </div>
        )}
      </div>

      <Overlay open={viewing !== null} origin={origin} onClose={() => setViewing(null)}>
        {viewing && (
          <QuestionView
            paperId={viewing.paperId}
            initial={viewing.question}
            onClose={() => setViewing(null)}
          />
        )}
      </Overlay>
    </div>
  )
}
