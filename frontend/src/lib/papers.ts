/** Derived facts about a set of papers.
 *
 * Each of these is silent when wrong — a list in the wrong order still looks
 * like a list, and a subject that falls through to the fallback glyph still
 * shows *a* glyph. They are pinned in papers.test.ts for that reason.
 */
import type { PaperRecord } from './types'

/** Subject glyph keywords. **Order is priority — first match wins.**
 * "Further Mathematics" has to precede "Mathematics" or it lands on the
 * plain-maths glyph. Matching on the subject *name* rather than the four-digit
 * code is what lets one entry cover a subject at both IGCSE and A Level
 * (0620 and 9701 are both Chemistry) without touching this table when a new
 * code is added to syllabus_config.json. */
export const SUBJECT_KEYWORDS: readonly (readonly [string, string])[] = [
  ['Chemistry', 'flask'],
  ['Physics', 'bolt'],
  ['Biology', 'dna'],
  ['Further Mathematics', 'sigma'],
  ['Mathematics', 'calculator'],
  ['Computer Science', 'terminal'],
  ['ICT', 'monitor'],
  ['Psychology', 'brain'],
  ['Geography', 'globe'],
  ['History', 'scroll'],
  ['Accounting', 'bank'],
  ['Economics', 'trending-up'],
  ['Business', 'briefcase'],
  ['Physical Education', 'football'],
  ['English', 'languages'],
  ['Chinese', 'languages'],
]

/** Unrecognised subjects get a written-on sheet — more like "a paper" than a
 * blank one. */
export const FALLBACK_GLYPH = 'file-text'

export function subjectGlyph(syllabusName: string | undefined): string {
  if (!syllabusName) return FALLBACK_GLYPH
  for (const [keyword, glyph] of SUBJECT_KEYWORDS) {
    if (syllabusName.includes(keyword)) return glyph
  }
  return FALLBACK_GLYPH
}

/** The question paper id *typed* spells, or '' when it is not a whole one.
 * The same rule as `modules.sittings.tidy_paper_id`. */
export function paperIdIn(typed: string): string {
  const id = typed.trim().toLowerCase()
  return /^\d{4}_[msw]\d{2}_qp_\d{1,2}$/.test(id) ? id : ''
}

/** `Q3a` → `Q3`; the id itself when it has no number to split on. The same rule
 * as `modules.question_pdf.main_question_id`. */
export function mainQuestion(id: string): string {
  return /^Q?\d+/.exec(id.trim())?.[0] ?? id.trim()
}

/** `9702_s24_qp_11` → `9702`. */
export function syllabusIdOf(paperId: string): string {
  return paperId.slice(0, 4)
}

/** Which paper of the syllabus this is: the second-to-last digit of the
 * variant. `_qp_12` / `_qp_13` → "1", `_qp_21` → "2". A single-digit variant
 * (`_qp_1`) uses that digit; anything without one lands in "?".
 *
 * It is what both the download tab's columns and a syllabus's per-paper
 * trends are grouped by. */
export function paperDigit(paperId: string): string {
  const variant = paperId.split('_').pop() ?? ''
  if (variant.length >= 2 && /\d/.test(variant[variant.length - 2])) {
    return variant[variant.length - 2]
  }
  if (/\d/.test(variant[0] ?? '')) return variant[0]
  return '?'
}

/** The order of the three exam series within a year.
 *
 * March (`m`) is the Feb/March series, `s` the May/June one and `w` the
 * Oct/Nov one. Anything else sorts after all three rather than being dropped,
 * so an id this table has not seen still appears in the list. */
const SERIES: Record<string, number> = { m: 0, s: 1, w: 2 }

/** `9709_s23_qp_12` → the year and series it was sat in. */
function examSession(paperId: string): [number, number] {
  const code = paperId.split('_')[1] ?? ''
  const year = Number(code.slice(1))
  return [
    Number.isFinite(year) ? year : Number.POSITIVE_INFINITY,
    SERIES[code[0]] ?? Object.keys(SERIES).length,
  ]
}

/** Chronological order: year, then March → Summer → Winter, then paper number.
 *
 * Sorting the ids as plain strings looks right on one year and is wrong across
 * two — the series letter sits left of the year, so `m24` lands before `s23`
 * and every March paper the user owns is bunched at the top of the list. */
export function comparePaperIds(a: string, b: string): number {
  const [ay, as] = examSession(a)
  const [by, bs] = examSession(b)
  return ay - by || as - bs || a.localeCompare(b)
}

export type PaperOrder = 'year' | 'component' | 'season'

/** The 卷子 view's three orders. Each leads with its own key and falls back to
 * chronological order, so papers that tie on it still read oldest first. */
export const PAPER_ORDERS: Record<PaperOrder, (a: string, b: string) => number> = {
  year: comparePaperIds,
  component: (a, b) => paperDigit(a).localeCompare(paperDigit(b)) || comparePaperIds(a, b),
  season: (a, b) => examSession(a)[1] - examSession(b)[1] || comparePaperIds(a, b),
}

/** Papers bucketed by syllabus code, buckets in code order and each bucket in
 * `compare` order, chronological unless told otherwise — what the 图标 view's
 * subject bands are built from. Ordering by code
 * rather than by size keeps a subject from jumping the queue the moment it
 * overtakes another. */
export function groupBySyllabus(
  records: readonly PaperRecord[],
  compare: (a: string, b: string) => number = comparePaperIds,
): [string, PaperRecord[]][] {
  const groups = new Map<string, PaperRecord[]>()
  for (const p of records) {
    const id = syllabusIdOf(p.paper_id)
    groups.set(id, [...(groups.get(id) ?? []), p])
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([id, list]) => [
      id,
      [...list].sort((x, y) => compare(x.paper_id, y.paper_id)),
    ])
}
