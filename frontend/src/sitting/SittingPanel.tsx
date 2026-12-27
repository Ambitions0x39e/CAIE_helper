import {
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react'
import { type PyApi, api } from '../lib/bridge'
import type { Intent } from '../lib/commands'
import { localDay } from '../lib/sittings'
import type {
  ExportRecord,
  QuestionChange,
  SimpleResult,
  Sitting,
  SittingDetail,
  SittingQuestion,
} from '../lib/types'
import { reloadSittings, useSittings } from '../lib/useSittings'
import { QuestionView } from '../tabs/manage/QuestionView'
import { ErrorSelect, Marks, TopicSelect } from '../tabs/mark/Marking'
import { paperOf, questionOf } from '../tabs/mark/cells'
import { patch, why } from '../tabs/mark/run'
import { ERROR_LABELS } from '../tabs/mark/types'
import { exportAnswers, handBack, saveBlank } from '../tabs/practice/Exports'
import { BackButton } from '../ui/BackButton'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Menu } from '../ui/Menu'
import { openAnswer, openPreview } from '../ui/PdfPreview'
import { TextInput } from '../ui/TextInput'
import { notify } from '../ui/Toast'
import { Block } from './Block'
import { openSitting } from './host'
import { group, keyOf, topicOf } from './questions'

/** Boxes in the page header: plain text until pointed at. */
const INLINE = 'selectable rounded-ui bg-transparent hover:bg-raised focus:bg-raised'

/** Rows that open something. Pulled out by their own padding, so the text
 * lines up with the headings and the hover fill has room around it. */
const ROW = '-mx-2 rounded-ui px-2 py-1 text-left hover:bg-raised'

/** The two groups the page is laid out in, side by side while they fit. */
const WIDE = { flex: '2 1 32rem' }
const NARROW = { flex: '1 1 16rem' }

/** Values edited in place. They are sent together, once the focus has left all
 * of them or Enter is pressed, never per keystroke: a date being typed passes
 * through the year 0002, and a score above the old full marks is refused until
 * the full marks are in too. A refused edit leaves the stored values showing.
 *
 * `send` must not reject. */
function useDraft(stored: readonly string[], send: (values: string[]) => Promise<void>) {
  const [draft, setDraft] = useState<string[] | null>(null)
  /** Enter sends without taking the focus away, so leaving comes after it. */
  const sent = useRef<string[] | null>(null)

  const commit = async () => {
    if (!draft || sent.current === draft) return
    sent.current = draft
    if (draft.some((v, i) => v !== stored[i])) await send(draft)
    // Typed again meanwhile: that edit is still to be sent.
    setDraft((d) => (d === draft ? null : d))
  }

  const shown = draft ?? stored
  return {
    shown,
    edit: (i: number, value: string) => setDraft(shown.map((v, at) => (at === i ? value : v))),
    group: {
      onBlur: (e: FocusEvent<HTMLElement>) => {
        // Still the active element when it is the window that lost the focus.
        if (e.target === document.activeElement) return
        if (!e.currentTarget.contains(e.relatedTarget)) void commit()
      },
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        if (e.key === 'Enter') void commit()
        if (e.key === 'Escape' && draft) {
          // The first Esc drops the edit, the next one closes the panel.
          e.stopPropagation()
          setDraft(null)
        }
      },
    },
  }
}

/** The numbers in *values*, or null once it has been said that one is not. */
function numbers(values: readonly string[]): number[] | null {
  const parsed = values.map((v) => (v.trim() === '' ? Number.NaN : Number(v)))
  if (parsed.every(Number.isFinite)) return parsed
  notify('bad', '分数不是数字')
  return null
}

/** Make one change to the sitting and show what came of it. Never rejects. */
type Change = (call: (a: PyApi) => Promise<SimpleResult>) => Promise<void>

const from = (e: { currentTarget: HTMLElement }) => e.currentTarget.getBoundingClientRect()

/** One sitting: what it scored, question by question, and all that can be
 * changed about it. Mounted afresh for every sitting opened. */
export function SittingPanel({
  id,
  navigate,
  onClose,
}: {
  id: string
  navigate: (intent: Intent) => void
  onClose: () => void
}) {
  const [detail, setDetail] = useState<SittingDetail | null>(null)
  /** 看题 has the panel; going back from it lands here again. */
  const [viewing, setViewing] = useState(false)
  /** False once this panel is gone: an answer landing later must not close the
   * one that took its place. */
  const live = useRef(true)
  /** Answers can land out of order; only the newest request counts. */
  const latest = useRef(0)

  const load = async () => {
    const mine = ++latest.current
    const current = () => live.current && mine === latest.current
    try {
      const r = await (await api()).sitting(id)
      if (!current()) return
      if (r.success) {
        setDetail(r)
        return
      }
      notify('bad', r.error ?? '打开失败')
      if (r.gone || !detail) onClose()
    } catch (err) {
      if (!current()) return
      notify('bad', why(err))
      if (!detail) onClose()
    }
  }

  useEffect(() => {
    live.current = true
    void load()
    return () => {
      live.current = false
    }
    // One sitting for the panel's life; `load` is a new closure every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const reread = async () => {
    await Promise.all([load(), reloadSittings()])
  }

  /** Reads everything again even after a refusal, which can still have written
   * part of the change. */
  const change: Change = async (call) => {
    try {
      const r = await call(await api())
      if (!r.success) notify('bad', r.error ?? '保存失败')
    } catch (err) {
      notify('bad', `保存失败：${why(err)}`)
    }
    await reread()
  }

  if (viewing && detail) {
    return <QuestionView paperId={detail.sitting.source} onClose={() => setViewing(false)} />
  }

  return (
    <div className="flex h-full flex-col gap-5">
      {detail ? (
        <Loaded
          detail={detail}
          navigate={navigate}
          change={change}
          reread={reread}
          onView={() => setViewing(true)}
          onDeleted={() => live.current && onClose()}
          onClose={onClose}
        />
      ) : (
        <BackButton onClick={onClose} />
      )}
    </div>
  )
}

function Loaded({
  detail,
  navigate,
  change,
  reread,
  onView,
  onDeleted,
  onClose,
}: {
  detail: SittingDetail
  navigate: (intent: Intent) => void
  change: Change
  reread: () => Promise<void>
  onView: () => void
  onDeleted: () => void
  onClose: () => void
}) {
  const { sitting, questions, topics, papers } = detail
  const id = sitting.sitting_id
  const whole = sitting.kind === 'paper'
  /** The question whose marking is shown. */
  const [open, setOpen] = useState<string | null>(null)
  /** Null while there is none to act on: not read yet, or gone. */
  const [record, setRecord] = useState<ExportRecord | null>(null)
  const all = useSittings()

  useEffect(() => {
    if (whole) return
    let live = true
    api()
      .then((a) => a.exports())
      .then((list) => {
        if (live) setRecord(list.find((r) => r.export_id === sitting.source) ?? null)
      })
      .catch((err) => live && notify('bad', `读不了导出记录：${why(err)}`))
    return () => {
      live = false
    }
  }, [whole, sitting.source])

  const { lost, missing, full, topic } = group(sitting, questions)
  const others = (all ?? []).filter((s) => s.source === sitting.source && s.sitting_id !== id)

  /** Into this sitting: all of it again, or only what it still lacks. */
  const grade = (only?: string[]) => {
    if (whole) {
      const rest = (only ?? []).map(questionOf)
      const answerPath = detail.has_answer ? sitting.answer_path : undefined
      patch({ target: { paperId: sitting.source, sittingId: id, rest, answerPath } })
      navigate({ tab: 'mark', view: 'setup', param: sitting.source })
    } else if (record) {
      void handBack(record, navigate, { sittingId: id, only })
    }
  }
  const gradable = whole || record !== null

  const show = (q: SittingQuestion) => setOpen((k) => (k === keyOf(q) ? null : keyOf(q)))
  const marking = (q: SittingQuestion) => (
    <Marking
      key={keyOf(q)}
      question={q}
      topics={topics[q.paper_id] ?? null}
      onEdit={(c) => change((a) => a.edit_question(id, q.paper_id, q.question_id, c))}
    />
  )

  return (
    <>
      <div className="shrink-0 space-y-2">
        <div className="flex items-center gap-3">
          <BackButton onClick={onClose} />
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-section font-semibold tabular-nums">
              {sitting.title}
            </span>
            {sitting.kind === 'practice' && (
              <span className="shrink-0 text-caption text-muted">练习</span>
            )}
          </div>
          <Button tone="accent" onClick={() => grade()} disabled={!gradable}>
            批改
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-baseline gap-4 tabular-nums">
            <Score
              sitting={sitting}
              typed={!questions.some((q) => q.editable)}
              change={change}
            />
            <span className="text-section font-semibold">{sitting.percentage.toFixed(1)}%</span>
            <span className="text-caption text-muted">
              <Day sitting={sitting} change={change} />
              {topic && ` · ${topic}`}
            </span>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {detail.has_answer && (
              <Button onClick={(e) => openAnswer(id, sitting.title, from(e))}>答卷</Button>
            )}
            {whole ? (
              papers[sitting.source]?.includes('qp') && <Button onClick={onView}>看题</Button>
            ) : (
              <>
                <Button onClick={() => saveBlank(sitting.source)} disabled={!record}>
                  空白卷
                </Button>
                <Button onClick={() => exportAnswers(sitting.source)} disabled={!record}>
                  答案
                </Button>
              </>
            )}
            <More detail={detail} onDeleted={onDeleted} reread={reread} />
          </div>
        </div>
      </div>

      {/* Full width, so the bar sits at the panel's edge and a row's hover fill
          is not cut off at the text's. */}
      <div className="-mx-7 flex min-h-0 flex-1 flex-wrap content-start items-start gap-x-8 gap-y-5 overflow-y-auto px-7">
        {(lost.length > 0 || missing.length > 0) && (
          <div className="min-w-0 border-t border-hairline pt-5" style={WIDE}>
            {lost.length > 0 && (
              <Block title="丢分" count={lost.length}>
                <div>
                  {lost.map((q) => {
                    const shown = open === keyOf(q)
                    const about = [
                      topic ? null : topicOf(q),
                      q.error_type && ERROR_LABELS[q.error_type],
                      q.comment,
                    ]
                    return (
                      <div key={keyOf(q)}>
                        <button
                          onClick={() => show(q)}
                          aria-expanded={shown}
                          className={`${ROW} flex w-[calc(100%+var(--spacing)*4)] items-baseline gap-3`}
                        >
                          <span className="shrink-0 tabular-nums">
                            {whole ? q.question_id : `${q.paper_id} ${q.question_id}`}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-caption text-muted">
                            {!shown && about.filter(Boolean).join(' · ')}
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {q.score}/{q.max_score}
                          </span>
                        </button>
                        {shown && marking(q)}
                      </div>
                    )
                  })}
                </div>
              </Block>
            )}
            {missing.length > 0 && (
              <Block
                title="没批到"
                count={missing.length}
                action={
                  <Button onClick={() => grade(sitting.missing)} disabled={!gradable}>
                    批改剩下的题
                  </Button>
                }
              >
                {[...new Set(missing.map(paperOf))].map((paper) => (
                  <PaperLine key={paper} paper={whole ? null : paper}>
                    {missing
                      .filter((k) => paperOf(k) === paper)
                      .map((k) => (
                        <span key={k} className="py-1">
                          {questionOf(k)}
                        </span>
                      ))}
                  </PaperLine>
                ))}
              </Block>
            )}
          </div>
        )}

        {(full.length > 0 || others.length > 0) && (
          <div className="min-w-0 border-t border-hairline pt-5" style={NARROW}>
            {full.length > 0 && (
              <Block title="全对" count={full.reduce((n, f) => n + f.questions.length, 0)}>
                <div>
                  {full.map((f) => (
                    <div key={f.paperId}>
                      <PaperLine paper={whole ? null : f.paperId}>
                        {f.questions.map((q) => (
                          <button
                            key={keyOf(q)}
                            onClick={() => show(q)}
                            aria-expanded={open === keyOf(q)}
                            className={ROW}
                          >
                            {q.question_id}{' '}
                            <span className="text-caption text-muted">{q.max_score}</span>
                          </button>
                        ))}
                      </PaperLine>
                      {f.questions.filter((q) => open === keyOf(q)).map(marking)}
                    </div>
                  ))}
                </div>
              </Block>
            )}
            {others.length > 0 && (
              <Block title="其他作答" count={others.length}>
                <div>
                  {others.map((s) => (
                    <button
                      key={s.sitting_id}
                      onClick={() => openSitting(s.sitting_id)}
                      className={`${ROW} flex w-[calc(100%+var(--spacing)*4)] items-baseline gap-3 tabular-nums`}
                    >
                      <span className="text-caption text-muted">{localDay(s.done_at)}</span>
                      <span>
                        {s.score_raw}/{s.score_total}
                      </span>
                      {s.partial && <span className="text-caption text-muted">部分</span>}
                      <span className="ml-auto">{s.percentage.toFixed(1)}%</span>
                    </button>
                  ))}
                </div>
              </Block>
            )}
          </div>
        )}
      </div>
    </>
  )
}

/** Questions of one paper on a line; a whole paper's need no paper named. */
function PaperLine({ paper, children }: { paper: string | null; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-4 tabular-nums">
      {paper && <span className="shrink-0">{paper}</span>}
      <div className="flex min-w-0 flex-wrap gap-x-4">{children}</div>
    </div>
  )
}

/** The page's one figure. Typed in when nothing was graded; otherwise it is the
 * questions added up, and only they can be edited. */
function Score({ sitting, typed, change }: { sitting: Sitting; typed: boolean; change: Change }) {
  const { shown, edit, group } = useDraft(
    [String(sitting.score_raw), String(sitting.score_total)],
    async (values) => {
      const marks = numbers(values)
      if (!marks) return
      const [score_raw, score_total] = marks
      await change((a) => a.edit_sitting(sitting.sitting_id, { score_raw, score_total }))
    },
  )
  if (!typed) {
    return (
      <span className="text-title font-semibold">
        {sitting.score_raw}/{sitting.score_total}
      </span>
    )
  }
  return (
    <span className="text-title font-semibold" {...group}>
      {['得分', '满分'].map((label, i) => (
        <span key={label}>
          {i > 0 && '/'}
          <input
            value={shown[i]}
            onChange={(e) => edit(i, e.target.value)}
            aria-label={label}
            inputMode="decimal"
            className={INLINE}
            style={{ width: `${Math.max(shown[i].length, 1) + 0.2}ch` }}
          />
        </span>
      ))}
    </span>
  )
}

function Day({ sitting, change }: { sitting: Sitting; change: Change }) {
  const { shown, edit, group } = useDraft([localDay(sitting.done_at)], async ([day]) => {
    // Compared as text: a cleared box, or a year still being typed.
    if (day < '2000') {
      notify('bad', '日期不对')
      return
    }
    await change((a) => a.edit_sitting(sitting.sitting_id, { day }))
  })
  return (
    <input
      type="date"
      aria-label="日期"
      // Holds the year to four digits; without a maximum it takes six.
      max="9999-12-31"
      value={shown[0]}
      onChange={(e) => edit(0, e.target.value)}
      className={INLINE}
      {...group}
    />
  )
}

/** One question's marking points, and what can be corrected about it. */
function Marking({
  question: q,
  topics,
  onEdit,
}: {
  question: SittingQuestion
  topics: Record<string, string> | null
  onEdit: (change: QuestionChange) => Promise<void>
}) {
  const { shown, edit, group } = useDraft([''], async (values) => {
    const marks = numbers(values)
    if (marks && marks[0] !== q.score) await onEdit({ score: marks[0] })
  })
  // A topic the list has since lost would show as an empty box.
  const listed =
    topics && q.topic_id && !(q.topic_id in topics)
      ? { ...topics, [q.topic_id]: q.topic_name ?? q.topic_id }
      : topics

  return (
    <div className="space-y-3 pt-1 pb-3">
      <Marks marks={q.marks} comment={q.comment} />
      {q.editable && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="block" {...group}>
            <span className="block text-caption text-muted">改分</span>
            <TextInput
              value={shown[0]}
              placeholder={String(q.score)}
              onChange={(v) => edit(0, v)}
              inputMode="decimal"
              className="mt-1 w-20"
            />
          </label>
          {listed && (
            <TopicSelect
              className="w-56"
              topics={listed}
              value={q.topic_id}
              onChange={(topic_id) => void onEdit({ topic_id })}
            />
          )}
          {q.score < q.max_score && (
            <ErrorSelect
              className="w-32"
              value={q.error_type}
              onChange={(error_type) => void onEdit({ error_type })}
            />
          )}
        </div>
      )}
    </div>
  )
}

/** The papers' own PDFs, and deleting the sitting. */
function More({
  detail: { sitting, papers },
  onDeleted,
  reread,
}: {
  detail: SittingDetail
  onDeleted: () => void
  reread: () => Promise<void>
}) {
  const [asking, setAsking] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const several = Object.keys(papers).length > 1

  const remove = async () => {
    setDeleting(true)
    let gone = false
    try {
      const r = await (await api()).delete_sitting(sitting.sitting_id)
      gone = r.success
      notify(gone ? 'ok' : 'bad', gone ? `已删除 ${sitting.title}` : (r.error ?? '删除失败'))
    } catch (err) {
      notify('bad', `删除失败：${why(err)}`)
    }
    setDeleting(false)
    setAsking(false)
    if (gone) {
      onDeleted()
      await reloadSittings()
    } else {
      // A delete cut short has taken some of the rows with it.
      await reread()
    }
  }

  return (
    <>
      <Menu
        items={[
          ...Object.entries(papers).flatMap(([paper, kinds]) =>
            kinds.map((kind) => ({
              label: several ? `${paper} ${kind.toUpperCase()}` : kind.toUpperCase(),
              run: (rect: DOMRect) => openPreview(paper, kind, rect),
            })),
          ),
          { label: '删除', danger: true, run: () => setAsking(true) },
        ]}
      />
      <Dialog
        open={asking}
        title={`确定删除 ${sitting.title}（${localDay(sitting.done_at)}）？`}
        onClose={() => setAsking(false)}
      >
        <div className="flex justify-end gap-2">
          <Button onClick={() => setAsking(false)}>取消</Button>
          <Button tone="danger" onClick={remove} disabled={deleting}>
            删除
          </Button>
        </div>
      </Dialog>
    </>
  )
}
