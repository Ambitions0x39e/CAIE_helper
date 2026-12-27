/** The pages inside a tab, named as headings: the one on screen is the page's
 * title and the others are the way to them.
 *
 * Not a `SegmentedStrip`, which is for how a page shows what it holds. The two
 * sit one above the other, and drawn alike they read as one level. */
export function PageTabs<T extends string>({
  items,
  value,
  onChange,
}: {
  items: readonly { id: T; label: string }[]
  value: T
  onChange: (id: T) => void
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
      {items.map((item) => (
        <button
          key={item.id}
          onClick={() => onChange(item.id)}
          aria-current={item.id === value}
          className={`rounded-ui text-title font-semibold ${
            item.id === value ? 'text-ink' : 'text-faint hover:text-muted'
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
