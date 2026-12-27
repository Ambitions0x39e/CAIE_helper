import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import { paperDigit } from '../../lib/papers'
import { localDay, pct, tally } from '../../lib/sittings'
import type { Sitting, Trend, WeakTopic } from '../../lib/types'
import { openSitting } from '../../sitting/host'
import { BackButton } from '../../ui/BackButton'
import { Button } from '../../ui/Button'
import { Donut } from '../../ui/Donut'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { notify } from '../../ui/Toast'
import { why } from '../mark/run'
import { ProgressLine, TrendChart } from './TrendChart'

/** A paper's marks over time need at least two points to be a line. */
const MIN_FOR_TREND = 2

/** The filter segment that keeps every paper of the syllabus. A paper number
 * is a single digit, so it cannot collide with this. */
const ALL = 'all'

const DONUT_SIZE = 96

/** A topic line and the reasons nested under it, read off the note's
 * Markdown: `- Vectors 3题 7/16分` then indented `  - 失误 4分：…`. */
function noteTopics(note: string): { topic: string; reasons: string[] }[] {
  const topics: { topic: string; reasons: string[] }[] = []
  for (const line of note.split('\n')) {
    const m = /^(\s*)-\s+(.+)$/.exec(line)
    if (!m) continue
    if (m[1] && topics.length) topics[topics.length - 1].reasons.push(m[2].trim())
    else topics.push({ topic: m[2].trim(), reasons: [] })
  }
  return topics
}

/** The topics one component loses the most on. Nothing at all while there are
 * none. */
function WeakTopics({
  syllabusId,
  component,
  records,
  navigate,
}: {
  syllabusId: string
  component: string
  /** Read again with these: a question can be corrected in the panel over this
   * one. */
  records: Sitting[]
  navigate: (intent: Intent) => void
}) {
  const [topics, setTopics] = useState<WeakTopic[]>([])

  useEffect(() => {
    let live = true
    api()
      .then((a) => a.weak_topics(syllabusId, component))
      .then((list) => live && setTopics(list))
      .catch((err) => live && notify('bad', `读不了弱项：${why(err)}`))
    return () => {
      live = false
    }
  }, [syllabusId, component, records])

  if (topics.length === 0) return null

  return (
    <div className="shrink-0 space-y-2 border-t border-hairline pt-4">
      <div className="text-section font-semibold">弱项</div>
      <div>
        {topics.map((t) => (
          <div key={t.topic_id} className="flex items-center gap-3 py-1">
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="truncate">{t.topic_name ?? t.topic_id}</span>
              <span className="shrink-0 text-caption text-muted tabular-nums">
                丢 {pct(t.loss_rate * 100)}
              </span>
            </div>
            <Button
              className="shrink-0"
              onClick={() =>
                navigate({
                  tab: 'practice',
                  view: 'topics',
                  practice: { subject: syllabusId, component, topics: [t.topic_id] },
                })
              }
            >
              练这个
            </Button>
          </div>
        ))}
      </div>
    </div>
  )
}

/** The tutor's note on one component. Takes the height the chart leaves and
 * scrolls inside it, so a long note never lengthens the page. Nothing at all
 * until one exists. */
function TutorNote({ syllabusId, component }: { syllabusId: string; component: string }) {
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    api()
      .then((a) => a.tutor_notes(syllabusId, component))
      .then(setNote)
      .catch(() => setNote(null))
  }, [syllabusId, component])

  const topics = noteTopics(note ?? '')
  if (topics.length === 0) return null

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 border-t border-hairline pt-4">
      <div className="shrink-0 text-section font-semibold">导师笔记</div>
      <ul className="selectable min-h-0 flex-1 list-disc space-y-1.5 overflow-y-auto pl-5 text-body">
        {topics.map((t, i) => (
          <li key={i}>
            {t.topic}
            {t.reasons.length > 0 && (
              <ul className="mt-1 list-[circle] space-y-1 pl-5 text-caption text-muted">
                {t.reasons.map((r, j) => (
                  <li key={j}>{r}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Every paper's place among its own grade boundaries, and the rank-sum
 * verdict on them. Null until it arrives, after the panel itself: a session
 * whose threshold file is not on disk yet is fetched first. */
function useTrend(attempts: Sitting[]): Trend | null {
  // All the answer depends on: a sitting can be edited while its ids stay.
  const key = JSON.stringify(
    attempts.map((a) => [a.sitting_id, a.score_raw, a.score_total, a.done_at]),
  )
  const [got, setGot] = useState<{ key: string; trend: Trend } | null>(null)
  useEffect(() => {
    let live = true
    const ids = (JSON.parse(key) as [string][]).map(([id]) => id)
    api()
      .then((a) => a.trend(ids))
      .then((trend) => live && setGot({ key, trend }))
      .catch(() => live && setGot({ key, trend: { points: {}, progress: null } }))
    return () => {
      live = false
    }
  }, [key])
  return got?.key === key ? got.trend : null
}

/** One syllabus: its trend, the weak topics, the tutor's note and every mark. */
export function SyllabusDetail({
  syllabusId,
  name,
  records,
  navigate,
  onClose,
}: {
  syllabusId: string
  name: string
  /** `whole()` sittings of this syllabus, oldest first. */
  records: Sitting[]
  navigate: (intent: Intent) => void
  onClose: () => void
}) {
  const [picked, setPaper] = useState(ALL)

  /** Which papers of this syllabus have been sat — Paper 1 and Paper 3 for
   * one subject, 1 through 5 for another. */
  const digits = useMemo(
    () => [...new Set(records.map((r) => paperDigit(r.source)))].sort(),
    [records],
  )

  /** `all`, or the paper number the marks are narrowed to. Deleting that
   * paper's last sitting, from the panel over this one, takes its segment. */
  const paper = digits.includes(picked) ? picked : ALL

  /** The component the note and the weak topics are about: the one picked, or
   * the only one. */
  const component = paper !== ALL ? paper : digits.length === 1 ? digits[0] : null

  const attempts = useMemo(
    () => records.filter((r) => paper === ALL || paperDigit(r.source) === paper),
    [records, paper],
  )
  const trend = useTrend(attempts)

  return (
    // Sized to the panel rather than to its content, so the marks scroll
    // inside their own column and the header, the filter and the chart stay
    // where they are.
    <div className="flex h-full flex-col gap-5">
      <div className="flex shrink-0 items-center gap-3">
        <BackButton onClick={onClose} />
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="text-section font-semibold tabular-nums">{syllabusId}</span>
          {name !== syllabusId && <span className="text-caption text-muted">{name}</span>}
        </div>
        <Donut
          tally={tally(records)}
          size={DONUT_SIZE}
          value={String(records.length)}
          label="次"
        />
      </div>

      {digits.length > 1 && (
        <div className="shrink-0">
          <SegmentedStrip
            items={[
              { id: ALL, label: '总览' },
              ...digits.map((d) => ({ id: d, label: `Paper ${d}` })),
            ]}
            value={paper}
            onChange={setPaper}
          />
        </div>
      )}

      {/* Two to one, the marks on the narrow side. With nothing to show the wide
          side is empty and steps aside for them. */}
      <div className="flex min-h-0 flex-1 gap-8">
        <div className="flex min-h-0 min-w-0 flex-[2_1_0%] flex-col gap-5 empty:hidden">
          {/* No heading: the strip above already names what is being plotted. */}
          {attempts.length >= MIN_FOR_TREND && (
            <div className="shrink-0 space-y-2 border-t border-hairline pt-4">
              <TrendChart attempts={attempts} points={trend?.points ?? {}} />
              {component && trend && <ProgressLine trend={trend} />}
            </div>
          )}
          {/* Both keyed so switching Paper starts from nothing rather than
              showing the last one's until the new one's arrives. */}
          {component && (
            <WeakTopics
              key={`weak-${component}`}
              syllabusId={syllabusId}
              component={component}
              records={records}
              navigate={navigate}
            />
          )}
          {component && (
            <TutorNote key={`note-${component}`} syllabusId={syllabusId} component={component} />
          )}
        </div>

        <div className="min-h-0 min-w-max flex-[1_1_0%] overflow-y-auto border-t border-hairline [scrollbar-gutter:stable]">
          <table className="w-full border-collapse text-body">
            <thead className="sticky top-0 z-10 bg-page">
              <tr className="text-caption text-muted">
                <th className="pb-1.5 pr-4 pt-4 text-left font-normal">Paper ID</th>
                <th className="pb-1.5 pr-4 pt-4 text-right font-normal">分数</th>
                <th className="pb-1.5 pr-4 pt-4 text-right font-normal">%</th>
                <th className="pb-1.5 pr-2 pt-4 text-right font-normal">日期</th>
              </tr>
            </thead>
            <tbody>
              {attempts.map((r) => (
                <tr
                  key={r.sitting_id}
                  onClick={(e) =>
                    openSitting(r.sitting_id, e.currentTarget.getBoundingClientRect())
                  }
                  className="cursor-default tabular-nums hover:bg-raised"
                >
                  <td className="py-1.5 pr-4">{r.source}</td>
                  <td className="py-1.5 pr-4 text-right">
                    {r.score_raw}/{r.score_total}
                  </td>
                  <td className="py-1.5 pr-4 text-right">{pct(r.percentage)}</td>
                  <td className="py-1.5 pr-2 text-right text-caption text-muted">
                    {localDay(r.done_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
