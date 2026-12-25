/** A run's result on one line: the marks largest, the rate beside them, the
 * question count after both. The one `text-title` on its page. */
export function Metric({ score, max, note }: { score: number; max: number; note: string }) {
  return (
    <div className="flex items-baseline gap-4 tabular-nums">
      <span className="text-title font-semibold">
        {score}/{max}
      </span>
      <span className="text-section font-semibold">
        {(max ? (score / max) * 100 : 0).toFixed(1)}%
      </span>
      <span className="text-caption text-muted">{note}</span>
    </div>
  )
}
