import { useEffect, useState, useSyncExternalStore } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import type { QuerySeason, SyllabusConfig } from '../../lib/types'
import { type Option, Select } from '../../ui/Select'
import { StepButton } from '../../ui/StepButton'
import { FIRST_YEAR, SEASONS } from '../download/session'
import { getSnapshot, startPractice, subscribe } from './job'
import { practiceSteps } from './steps'

const thisYear = new Date().getFullYear()
const YEARS: string[] = []
for (let y = thisYear; y >= FIRST_YEAR; y--) YEARS.push(String(y))
const YEAR_OPTIONS = YEARS.map((y) => ({ value: y, label: y }))
const SEASON_OPTIONS = SEASONS.map((s) => ({ value: s.code, label: s.label }))

/** What the topics are picked from, and the ones picked. One value, so another
 * subject or component always takes its topics with it. */
interface Choice {
  subject: string
  component: string
  /** Can name topics the list lacks: it is filled in before the list arrives. */
  topics: ReadonlySet<string>
}

const choose = (subject: string, component = '', topics: readonly string[] = []): Choice => ({
  subject,
  component,
  topics: new Set(topics),
})

/** The first paper of a syllabus, nothing picked. */
const firstPaper = (s: SyllabusConfig) => choose(s.syllabus_id, s.paper_types[0]?.digit)

/** `options` with `value` among them: a syllabus can be graded and practised
 * without the config listing it or its papers. */
const including = (options: Option[], value: string): Option[] =>
  !value || options.some((o) => o.value === value)
    ? options
    : [{ value, label: value }, ...options]

export function Topics({ intent }: { intent?: Intent | null }) {
  const [syllabuses, setSyllabuses] = useState<SyllabusConfig[]>([])
  const [choice, setChoice] = useState(() => choose(''))
  const { subject, component } = choice
  const [fromYear, setFromYear] = useState(String(thisYear - 2))
  const [fromSeason, setFromSeason] = useState<QuerySeason>('s')
  const [toYear, setToYear] = useState(String(thisYear - 1))
  const [toSeason, setToSeason] = useState<QuerySeason>('w')
  /** The last answer, with what it was asked for. */
  const [listed, setListed] = useState<{
    subject: string
    component: string
    topics: Record<string, string> | null
    error: string | null
  } | null>(null)
  const { busy, stage, failed } = useSyncExternalStore(subscribe, getSnapshot)

  /** The intent last filled in from: what is changed by hand afterwards stays. */
  const [taken, setTaken] = useState<Intent | null>(null)
  if (intent?.practice && intent !== taken) {
    setTaken(intent)
    setChoice(choose(intent.practice.subject, intent.practice.component, intent.practice.topics))
  }

  useEffect(() => {
    api()
      .then((a) => a.syllabuses())
      .then((list) => {
        const sorted = [...list].sort((a, b) => a.syllabus_id.localeCompare(b.syllabus_id))
        setSyllabuses(sorted)
        if (sorted.length > 0) setChoice((c) => (c.subject ? c : firstPaper(sorted[0])))
      })
      .catch(() => setSyllabuses([]))
  }, [])

  const paperTypes = syllabuses.find((s) => s.syllabus_id === subject)?.paper_types ?? []

  useEffect(() => {
    if (!subject || !component) return
    let live = true
    const land = (topics: Record<string, string> | null, error: string | null) => {
      if (live) setListed({ subject, component, topics, error })
    }
    api()
      .then((a) => a.practice_topics(subject, component))
      .then((r) =>
        r.success ? land(r.topics ?? {}, null) : land(null, r.error ?? '拿不到 topic 列表'),
      )
      .catch((err) => land(null, String(err instanceof Error ? err.message : err)))
    return () => {
      live = false
    }
  }, [subject, component])

  const current =
    listed?.subject === subject && listed.component === component ? listed : null
  const topics = current?.topics ?? null
  const picked = Object.keys(topics ?? {}).filter((id) => choice.topics.has(id))

  const toggle = (id: string) => {
    const next = new Set(choice.topics)
    if (!next.delete(id)) next.add(id)
    setChoice({ ...choice, topics: next })
  }

  const generate = () =>
    startPractice(subject, component, Number(fromYear), fromSeason, Number(toYear), toSeason, picked)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-2">
        <Select
          className="min-w-0 flex-[3_1_15rem]"
          label="科目"
          value={subject}
          onChange={(id) => {
            const next = syllabuses.find((s) => s.syllabus_id === id)
            if (next) setChoice(firstPaper(next))
          }}
          options={including(
            syllabuses.map((s) => ({ value: s.syllabus_id, label: `${s.syllabus_id} — ${s.name}` })),
            subject,
          )}
        />
        <Select
          className="min-w-0 flex-[2_1_11rem]"
          label="卷子"
          value={component}
          onChange={(digit) => setChoice(choose(subject, digit))}
          options={including(
            paperTypes.map((p) => ({ value: p.digit, label: `${p.digit} — ${p.name}` })),
            component,
          )}
        />
        <div className="flex flex-[2_1_25rem] items-end gap-2">
          <Select className="min-w-0 grow basis-0" label="从" value={fromYear} onChange={setFromYear} options={YEAR_OPTIONS} />
          <Select
            className="min-w-0 grow basis-0"
            value={fromSeason}
            onChange={(v) => setFromSeason(v as QuerySeason)}
            options={SEASON_OPTIONS}
          />
          <Select className="min-w-0 grow basis-0" label="到" value={toYear} onChange={setToYear} options={YEAR_OPTIONS} />
          <Select
            className="min-w-0 grow basis-0"
            value={toSeason}
            onChange={(v) => setToSeason(v as QuerySeason)}
            options={SEASON_OPTIONS}
          />
        </div>
      </div>

      {current?.error && <div className="text-caption text-warn">{current.error}</div>}
      {topics && (
        <div
          className="grid gap-x-5 gap-y-2.5 border-t border-hairline pt-5"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(16rem, 1fr))' }}
        >
          {Object.entries(topics).map(([id, name]) => (
            <label key={id} className="flex items-baseline gap-2">
              <input
                type="checkbox"
                checked={choice.topics.has(id)}
                onChange={() => toggle(id)}
                disabled={busy}
              />
              <span>
                {name} <span className="text-caption text-faint tabular-nums">{id}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      <div className="flex items-center gap-3">
        <StepButton
          running={busy}
          steps={practiceSteps(stage)}
          failed={failed}
          onClick={generate}
          disabled={picked.length === 0}
        >
          生成
        </StepButton>
      </div>
    </div>
  )
}
