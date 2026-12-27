import { useKept } from '../../lib/kept'
import { localDay, pct } from '../../lib/sittings'
import type { Sitting } from '../../lib/types'
import { useSittings } from '../../lib/useSittings'
import { openSitting } from '../../sitting/host'
import { COLUMN, ROW } from '../../ui/row'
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

  if (all === null) return null

  // They arrive the latest done first.
  const shown = all.filter((s) => kind === ALL || s.kind === kind)

  return (
    <div className="space-y-4">
      <SegmentedStrip items={KINDS} value={kind} onChange={setKind} />

      <div>
        {shown.length === 0 && <div className="text-muted">没有作答。</div>}
        {shown.map((s) => (
          <button
            key={s.sitting_id}
            onClick={(e) => openSitting(s.sitting_id, e.currentTarget.getBoundingClientRect())}
            className={ROW}
          >
            <span className="flex min-w-0 flex-1 items-baseline gap-2.5">
              <span className="truncate">{s.title}</span>
              <span className="shrink-0 text-caption text-faint">
                {[s.kind !== 'paper' && kindLabel(s.kind), s.partial && '部分']
                  .filter(Boolean)
                  .join('，')}
              </span>
            </span>
            <span className="shrink-0 text-caption text-muted">{localDay(s.done_at)}</span>
            <span className="w-16 shrink-0 text-right text-muted">
              {s.score_raw}/{s.score_total}
            </span>
            <span className={COLUMN}>{pct(s.percentage)}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
