/** How a sitting's questions split into the panel's blocks.
 *
 * Nothing here imports JSX, so `node --test` can reach it.
 */
import type { Sitting, SittingQuestion } from '../lib/types'
import { compareResultKeys, resultKey } from '../tabs/mark/cells.ts'

export interface Grouped {
  /** Paper, then reading order within it — as are the other two. */
  lost: SittingQuestion[]
  /** `"<paper_id>:<question>"`. */
  missing: string[]
  full: { paperId: string; questions: SittingQuestion[] }[]
  /** The one topic every question is on; null when they differ or one has none. */
  topic: string | null
}

export const keyOf = (q: SittingQuestion) => resultKey(q.paper_id, q.question_id)

export const topicOf = (q: SittingQuestion) => q.topic_name ?? q.topic_id

export function group(sitting: Sitting, questions: readonly SittingQuestion[]): Grouped {
  const ordered = [...questions].sort((a, b) => compareResultKeys(keyOf(a), keyOf(b)))
  const full = new Map<string, SittingQuestion[]>()
  for (const q of ordered) {
    if (q.score >= q.max_score) full.set(q.paper_id, [...(full.get(q.paper_id) ?? []), q])
  }
  const topics = new Set(ordered.map(topicOf))
  return {
    lost: ordered.filter((q) => q.score < q.max_score),
    missing: [...sitting.missing].sort(compareResultKeys),
    full: [...full].map(([paperId, list]) => ({ paperId, questions: list })),
    topic: topics.size === 1 ? [...topics][0] : null,
  }
}
