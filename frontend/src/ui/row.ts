/** A line of a list, ruled off from the one above. */
export const LINE =
  'relative isolate flex w-full items-center border-t border-hairline text-left tabular-nums'

/** One that opens something. The hover fill reaches past the text on both
 * sides, so the text itself stays on the page's edge. */
export const ROW =
  `${LINE} h-9 gap-4 before:absolute before:-inset-x-3 before:inset-y-0 before:-z-10 ` +
  'before:rounded-ui before:transition-colors not-disabled:hover:before:bg-raised'

/** A column of figures; the headings above share the width. */
export const COLUMN = 'w-14 shrink-0 text-right'

/** What can be done with a line, as a word at its end. */
export const LINE_ACTION =
  'shrink-0 rounded-ui px-2.5 py-1 font-medium enabled:hover:bg-raised disabled:opacity-40'
