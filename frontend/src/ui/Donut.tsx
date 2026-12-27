import type { Tally } from '../lib/sittings'

/** Ring thickness as a share of the diameter. */
const RING = 0.08

/** The tally as a ring: the share earned, drawn over a full track with one
 * stroked circle. */
export function Donut({
  tally,
  size,
  value,
  label,
}: {
  tally: Tally
  size: number
  value?: string
  label?: string
}) {
  const stroke = size * RING
  const r = (size - stroke) / 2
  const circumference = 2 * Math.PI * r
  const earned = (tally.earned / (tally.total || 1)) * circumference

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--ui-hairline)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--ui-accent)"
          strokeWidth={stroke}
          strokeDasharray={`${earned} ${circumference - earned}`}
          // Start at 12 o'clock rather than 3.
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      {value && (
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span
            className="font-semibold tabular-nums leading-none tracking-[-0.022em]"
            style={{ fontSize: size * 0.22 }}
          >
            {value}
          </span>
          {label && (
            <span className="mt-0.5 text-muted" style={{ fontSize: size * 0.1 }}>
              {label}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
