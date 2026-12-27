/** What the mistake rows add up to. */
import type { MistakeRecord } from './types'

/** Matches `modules.marking.mistakes._KEY_SEP`. */
const KEY_SEP = ' · '
export const UNCLASSIFIED = '未分类'

/** The filter key one record belongs to: `9701 · Equilibria`. */
export function topicKey(r: MistakeRecord): string {
  return `${r.paper_id.split('_')[0]}${KEY_SEP}${r.topic_name || UNCLASSIFIED}`
}

export interface TopicLoss {
  /** What 错题本 filters by. */
  key: string
  subject: string
  name: string
  /** Marks lost. */
  lost: number
}

/** Marks lost per topic over every mistake on record, the most first. A
 * mistake filed under no topic is left out. */
export function lostByTopic(records: readonly MistakeRecord[]): TopicLoss[] {
  const topics = new Map<string, TopicLoss>()
  for (const r of records) {
    if (!r.topic_name) continue
    const key = topicKey(r)
    const lost = (topics.get(key)?.lost ?? 0) + r.max_score - r.score
    topics.set(key, { key, subject: r.paper_id.split('_')[0], name: r.topic_name, lost })
  }
  return [...topics.values()].sort((a, b) => b.lost - a.lost || a.key.localeCompare(b.key))
}
