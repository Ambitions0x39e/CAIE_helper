import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/bridge'
import { useKept } from '../../lib/kept'
import type { Intent } from '../../lib/commands'
import type { PaperRecord, SyllabusConfig } from '../../lib/types'
import { PushTrack } from '../../ui/PushTrack'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { notify } from '../../ui/Toast'
import { Organize } from './Organize'
import { Overview } from './Overview'

const SECTIONS = [
  { id: 'overview', label: '总览' },
  { id: 'organize', label: '整理' },
] as const
type SectionId = (typeof SECTIONS)[number]['id']

export function ManageTab({
  intent,
  onConsumed,
}: {
  intent?: Intent | null
  onConsumed?: () => void
}) {
  const [section, setSection] = useKept<SectionId>('manage.section', 'overview')
  const [dir, setDir] = useState(1)
  const [papers, setPapers] = useState<PaperRecord[]>([])
  const [syllabuses, setSyllabuses] = useState<SyllabusConfig[]>([])
  /** The palette's request, held for 整理, which reads the layout out of it.
   * Held as the object so asking twice for the same thing is two distinct
   * requests. */
  const [sub, setSub] = useState<Intent | null>(null)

  const index = SECTIONS.findIndex((s) => s.id === section)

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

  const go = (id: SectionId) => {
    setDir(SECTIONS.findIndex((s) => s.id === id) > index ? 1 : -1)
    setSection(id)
  }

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
      <SegmentedStrip items={SECTIONS} value={section} onChange={go} />
      <PushTrack step={index} dir={dir}>
        {section === 'overview' ? (
          <Overview syllabuses={syllabuses} />
        ) : (
          <Organize
            papers={papers}
            syllabuses={syllabuses}
            reload={reload}
            intent={sub}
          />
        )}
      </PushTrack>
    </div>
  )
}
