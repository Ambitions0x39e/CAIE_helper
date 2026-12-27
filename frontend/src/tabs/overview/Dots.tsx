import type { Sitting } from '../../lib/types'

const H = 30
const R = 2.5
/** Centre to centre. Fixed, so a row's length is how many papers were sat. */
const STEP = 9
const PAD = 4

/** One subject's papers in the order they were done, each at the height of its
 * score. `floor` is the bottom of the scale; every row is given the same one,
 * so they can be read against each other. The latest is at the right end. */
export function Dots({ records, floor }: { records: Sitting[]; floor: number }) {
  const width = PAD * 2 + (records.length - 1) * STEP
  const x = (i: number) => PAD + i * STEP
  const y = (mark: number) => H - PAD - ((mark - floor) / (100 - floor || 1)) * (H - PAD * 2)
  const last = records.length - 1
  return (
    <svg width={width} height={H} className="shrink-0" aria-hidden>
      <polyline
        points={records.map((r, i) => `${x(i)},${y(r.percentage)}`).join(' ')}
        fill="none"
        stroke="var(--ui-hairline-strong)"
      />
      {records.map((r, i) => (
        <circle
          key={r.sitting_id}
          cx={x(i)}
          cy={y(r.percentage)}
          r={i === last ? R + 1 : R}
          fill={i === last ? 'var(--ui-accent)' : 'var(--ui-faint)'}
        />
      ))}
    </svg>
  )
}
