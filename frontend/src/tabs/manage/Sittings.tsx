import { useKept } from '../../lib/kept'
import { localDay, pct, subjectsOf } from '../../lib/sittings'
import type { Sitting } from '../../lib/types'
import { useSittings } from '../../lib/useSittings'
import { openSitting } from '../../sitting/host'
import { SegmentedStrip } from '../../ui/SegmentedStrip'

/** The filter segment that keeps everything. */
const ALL = 'all'

const KINDS = [
  { id: ALL, label: '全部' },
  { id: 'paper', label: '整卷' },
  { id: 'practice', label: '练习' },
  { id: 'mistakes', label: '错题' },
] as const
type KindId = (typeof KINDS)[number]['id']

const kindLabel = (kind: Sitting['kind']) => KINDS.find((k) => k.id === kind)?.label

/** Every sitting on record, the latest done first. */
export function Sittings() {
  const all = useSittings()
  const [kind, setKind] = useKept<KindId>('manage.sittings.kind', ALL)
  const [subject, setSubject] = useKept<string>('manage.sittings.subject', ALL)

  if (all === null) return null

  const subjects = [...new Set(all.flatMap(subjectsOf))].sort()
  // A subject goes with its last sitting.
  const picked = subjects.includes(subject) ? subject : ALL
  // They arrive the latest done first.
  const shown = all.filter(
    (s) =>
      (kind === ALL || s.kind === kind) &&
      (picked === ALL || subjectsOf(s).includes(picked)),
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedStrip
          items={[ALL, ...subjects].map((id) => ({ id, label: id === ALL ? '全部' : id }))}
          value={picked}
          onChange={setSubject}
        />
        <SegmentedStrip items={KINDS} value={kind} onChange={setKind} />
      </div>

      <div className="border-t border-hairline pt-3">
        {shown.length === 0 && <div className="text-muted">没有作答。</div>}
        {shown.map((s) => (
          <button
            key={s.sitting_id}
            onClick={(e) => openSitting(s.sitting_id, e.currentTarget.getBoundingClientRect())}
            className="flex w-full items-baseline gap-3 rounded-ui px-2 py-1 text-left
                       tabular-nums hover:bg-raised"
          >
            <span className="flex min-w-0 flex-1 items-baseline gap-3">
              <span className="truncate">{s.title}</span>
              <span className="shrink-0 text-caption text-muted">
                {kindLabel(s.kind)} · {localDay(s.done_at)}
                {s.partial && ' · 部分'}
              </span>
            </span>
            <span className="shrink-0">
              {s.score_raw}/{s.score_total}
            </span>
            <span className="w-14 shrink-0 text-right">{pct(s.percentage)}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
