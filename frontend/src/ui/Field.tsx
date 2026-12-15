import type { InputHTMLAttributes } from 'react'

/** A labelled text input, with the label above.
 *
 * Roomier padding than the bare `TextInput`: this one stands alone in a form
 * column rather than sitting at the end of a settings row. */
export function Field({
  label,
  ...input
}: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="block text-caption text-muted">{label}</span>
      <input
        {...input}
        className="selectable mt-1 w-full rounded-ui border border-hairline bg-raised
                   px-2.5 py-1.5 text-body text-ink placeholder:text-faint"
      />
    </label>
  )
}
