import { localDay } from '../lib/sittings'
import type { Sitting } from '../lib/types'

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
          className="-mx-2 flex w-[calc(100%+var(--spacing)*4)] items-baseline gap-3 rounded-ui px-2
                     py-1 text-left tabular-nums hover:bg-raised"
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
  )
}
