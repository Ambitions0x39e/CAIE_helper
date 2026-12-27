/** What the sittings on record add up to. Every function takes them in any
 * order.
 *
 * `done_at` is compared as a moment, never as text: the dates on record carry
 * different UTC offsets.
 */
import { mainQuestion, paperDigit, syllabusIdOf } from './papers.ts'
import type { ExportRecord, Sitting } from './types'

/** How a set of sittings splits, one unit per sitting, not per mark. */
export interface Tally {
  total: number
  earned: number
  lost: number
}

/** Percentages, over `whole()`. */
export interface Stats {
  count: number
  average: number
  best: number
  latest: number
}

const byDone = (a: Sitting, b: Sitting) => Date.parse(a.done_at) - Date.parse(b.done_at)

/** The sittings of complete whole papers, oldest done first — the only ones
 * comparable with each other. */
export function whole(all: readonly Sitting[]): Sitting[] {
  return all.filter((s) => s.kind === 'paper' && !s.partial).sort(byDone)
}

export function stats(all: readonly Sitting[]): Stats | null {
  const marks = whole(all).map((s) => s.percentage)
  if (marks.length === 0) return null
  return {
    count: marks.length,
    average: marks.reduce((a, b) => a + b, 0) / marks.length,
    best: Math.max(...marks),
    latest: marks[marks.length - 1],
  }
}

export function tally(all: readonly Sitting[]): Tally {
  const of = whole(all)
  const earned = of.reduce((sum, s) => sum + s.percentage / 100, 0)
  return { total: of.length, earned, lost: of.length - earned }
}

/** `whole()` bucketed by syllabus code, buckets in code order. */
export function bySyllabus(all: readonly Sitting[]): [string, Sitting[]][] {
  const groups = new Map<string, Sitting[]>()
  for (const s of whole(all)) {
    const id = syllabusIdOf(s.source)
    groups.set(id, [...(groups.get(id) ?? []), s])
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
}

/** Every sitting of one paper, in the order given. Without regard to case: a
 * row in the library can spell its id in capitals. */
export function sittingsOf(all: readonly Sitting[], paperId: string): Sitting[] {
  const id = paperId.toLowerCase()
  return all.filter((s) => s.source.toLowerCase() === id)
}

export function latestOf(all: readonly Sitting[], paperId: string): Sitting | null {
  return whole(sittingsOf(all, paperId)).at(-1) ?? null
}

/** The syllabuses a sitting belongs under: the four-digit codes standing alone
 * in its title. A batch of mistakes can name two. */
export function subjectsOf(s: Sitting): string[] {
  return [...new Set(s.title.match(/(?<![\dA-Za-z])\d{4}(?![\dA-Za-z])/g))]
}

/** Full marks of the last paper sat from the same syllabus and component. */
export function lastTotal(all: readonly Sitting[], paperId: string): number | null {
  const component = (id: string) => `${syllabusIdOf(id)}/${paperDigit(id)}`
  const same = whole(all).filter((s) => component(s.source) === component(paperId))
  return same.at(-1)?.score_total ?? null
}

/** The latest sitting of an export; null while it has not been handed back. */
export function gradedAs(all: readonly Sitting[], exportId: string): Sitting | null {
  return all.filter((s) => s.source === exportId).sort(byDone).at(-1) ?? null
}

/** How many of a paper's main questions were in an export that has been handed
 * back, each counted once. */
export function practisedIn(
  all: readonly Sitting[],
  exports: readonly ExportRecord[],
  paperId: string,
): number {
  const id = paperId.toLowerCase()
  const done = exports
    .filter((r) => gradedAs(all, r.export_id))
    .flatMap((r) => r.questions)
    .filter((q) => q.paper_id.toLowerCase() === id)
  return new Set(done.map((q) => mainQuestion(q.question_id))).size
}

export const pct = (value: number) => `${value.toFixed(1)}%`

/** The calendar day of a moment where the user is, as `"2026-10-01"`. */
export function localDay(iso: string): string {
  const d = new Date(iso)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}
