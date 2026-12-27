import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import type { PaperRecord, SyllabusConfig } from '../../lib/types'
import { notify } from '../../ui/Toast'
import { Organize } from './Organize'

export function ManageTab({
  intent,
  onConsumed,
}: {
  intent?: Intent | null
  onConsumed?: () => void
}) {
  const [papers, setPapers] = useState<PaperRecord[]>([])
  const [syllabuses, setSyllabuses] = useState<SyllabusConfig[]>([])
  /** The palette's request, held for 整理, which reads the layout out of it.
   * Held as the object so asking twice for the same thing is two distinct
   * requests. */
  const [sub, setSub] = useState<Intent | null>(null)

  // A table that cannot be read keeps the list already on screen.
  const reload = useCallback(() => {
    api()
      .then((a) => a.papers())
      .then(setPapers)
      .catch((err) =>
        notify('bad', `读不了卷子：${err instanceof Error ? err.message : err}`),
      )
  }, [])

  useEffect(() => {
    reload()
    api()
      .then((a) => a.syllabuses())
      .then(setSyllabuses)
      .catch(() => setSyllabuses([]))
  }, [reload])

  useEffect(() => {
    if (!intent || intent.tab !== 'manage') return
    setSub(intent)
    onConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent])

  return <Organize papers={papers} syllabuses={syllabuses} reload={reload} intent={sub} />
}
