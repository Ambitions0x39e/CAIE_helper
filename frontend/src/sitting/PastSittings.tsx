import { localDay, pct } from '../lib/sittings'
import type { Sitting } from '../lib/types'
import { COLUMN, ROW } from '../ui/row'

/** Sittings of one paper or export, a line each. */
export function PastSittings({
  list,
  onOpen,
}: {
  list: Sitting[]
  onOpen: (id: string, from: DOMRect) => void
}) {
  return (
    <div>
      {list.map((s) => (
        <button
          key={s.sitting_id}
          onClick={(e) => onOpen(s.sitting_id, e.currentTarget.getBoundingClientRect())}
          className={ROW}
        >
          <span className="min-w-0 flex-1 text-caption text-muted">
            {localDay(s.done_at)}
            {s.partial && '，部分'}
          </span>
          <span className="text-muted">
            {s.score_raw}/{s.score_total}
          </span>
          <span className={COLUMN}>{pct(s.percentage)}</span>
        </button>
      ))}
    </div>
  )
}
