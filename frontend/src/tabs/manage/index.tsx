import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/bridge'
import type { Intent } from '../../lib/commands'
import { useKept } from '../../lib/kept'
import type { PaperRecord, SyllabusConfig } from '../../lib/types'
import { PushTrack } from '../../ui/PushTrack'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { notify } from '../../ui/Toast'
import { why } from '../mark/run'
import { Organize } from './Organize'
import { Sittings } from './Sittings'

const SECTIONS = [
  { id: 'papers', label: '卷子' },
  { id: 'sittings', label: '作答记录' },
] as const
type SectionId = (typeof SECTIONS)[number]['id']

export function ManageTab({
  intent,
  onConsumed,
  navigate,
}: {
  intent?: Intent | null
  onConsumed?: () => void
  /** Hands an intent to another tab — 批改 starts from a paper. */
  navigate: (intent: Intent) => void
}) {
  const [section, setSection] = useKept<SectionId>('manage.section', 'papers')
  const [dir, setDir] = useState(1)
  /** Null until read: an empty library is only said once it is known. */
  const [papers, setPapers] = useState<PaperRecord[] | null>(null)
  const [syllabuses, setSyllabuses] = useState<SyllabusConfig[]>([])
  /** The palette's request, held for 卷子, which reads the layout out of it.
   * Held as the object so asking twice for the same thing is two distinct
   * requests. */
  const [sub, setSub] = useState<Intent | null>(null)

  const index = SECTIONS.findIndex((s) => s.id === section)

  const go = (id: SectionId) => {
    setDir(SECTIONS.findIndex((s) => s.id === id) > index ? 1 : -1)
    setSection(id)
  }

  // A table that cannot be read keeps the list already on screen.
  const reload = useCallback(() => {
    api()
      .then((a) => a.papers())
      .then(setPapers)
      .catch((err) => notify('bad', `读不了卷子：${why(err)}`))
  }, [])

  useEffect(() => {
    reload()
    api()
      .then((a) => a.syllabuses())
      .then(setSyllabuses)
      .catch((err) => notify('bad', `读不了科目：${why(err)}`))
  }, [reload])

  useEffect(() => {
    if (!intent || intent.tab !== 'manage') return
    const target = SECTIONS.find((s) => s.id === intent.view)?.id
    if (target) go(target)
    setSub(intent)
    onConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent])

  return (
    <div className="space-y-4">
      <SegmentedStrip
        items={SECTIONS}
        value={section}
        onChange={(id) => {
          // 卷子 mounts afresh and would take the old request over the layout
          // picked by hand since.
          setSub(null)
          go(id)
        }}
      />
      <PushTrack step={index} dir={dir}>
        {section === 'sittings' ? (
          <Sittings />
        ) : (
          <Organize
            papers={papers}
            syllabuses={syllabuses}
            reload={reload}
            intent={sub}
            navigate={navigate}
          />
        )}
      </PushTrack>
    </div>
  )
}
