/** One graded question's marking, as the results page and a sitting show it. */
import { Select } from '../../ui/Select'
import { ERROR_LABELS, type ErrorType, type MarkDetail, UNCLASSIFIED } from './types'

/** Stands in for "no topic" in the picker: an empty option value is what a
 * listbox uses to mean nothing is chosen, not that 未分类 was. */
const NONE = '__none__'

/** The marking points, awarded or not, and the grader's comment. */
export function Marks({ marks, comment }: { marks: readonly MarkDetail[]; comment: string }) {
  return (
    <>
      {marks.length > 0 && (
        <div className="space-y-1.5">
          {marks.map((m, i) => (
            <div key={`${m.code}-${i}`} className="flex gap-2 text-caption">
              <span className={`shrink-0 tabular-nums ${m.awarded ? 'text-ok' : 'text-bad'}`}>
                {m.awarded ? '✓' : '✗'} {m.code}
              </span>
              <span className="selectable text-muted">{m.reason}</span>
            </div>
          ))}
        </div>
      )}
      {comment && <p className="selectable text-caption text-muted">{comment}</p>}
    </>
  )
}

export function TopicSelect({
  topics,
  value,
  onChange,
  className,
}: {
  topics: Record<string, string>
  value: string | null
  onChange: (topic: string | null) => void
  className?: string
}) {
  return (
    <Select
      className={className}
      label="topic"
      value={value ?? NONE}
      onChange={(v) => onChange(v === NONE ? null : v)}
      options={[
        { value: NONE, label: UNCLASSIFIED },
        ...Object.entries(topics).map(([id, name]) => ({ value: id, label: name })),
      ]}
    />
  )
}

export function ErrorSelect({
  value,
  onChange,
  className,
}: {
  value: ErrorType | null
  onChange: (error: ErrorType | null) => void
  className?: string
}) {
  return (
    <Select
      className={className}
      label="丢分原因"
      value={value ?? NONE}
      onChange={(v) => onChange(v === NONE ? null : (v as ErrorType))}
      options={[
        { value: NONE, label: UNCLASSIFIED },
        ...Object.entries(ERROR_LABELS).map(([id, label]) => ({ value: id, label })),
      ]}
    />
  )
}
