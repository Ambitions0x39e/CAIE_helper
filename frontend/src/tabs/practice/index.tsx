import { useEffect, useState } from 'react'
import type { Intent } from '../../lib/commands'
import { PageTabs } from '../../ui/PageTabs'
import { Exports } from './Exports'
import { Mistakes } from './Mistakes'
import { Topics } from './Topics'

const SECTIONS = [
  { id: 'topics', label: '专项练习' },
  { id: 'mistakes', label: '错题本' },
  { id: 'exports', label: '导出记录' },
] as const
type SectionId = (typeof SECTIONS)[number]['id']

export function PracticeTab({
  intent,
  onConsumed,
  navigate,
}: {
  intent?: Intent | null
  onConsumed?: () => void
  /** Hands an intent to another tab — a hand-back lands on 批改. */
  navigate?: (intent: Intent) => void
}) {
  const [section, setSection] = useState<SectionId>('topics')
  /** The last request, held for the section it is for: 错题本 reads the grouping
   * and the topic out of it, 专项练习 what to fill in. Held as the object so
   * asking twice for the same thing is two distinct requests. */
  const [sub, setSub] = useState<Intent | null>(null)

  useEffect(() => {
    if (!intent || intent.tab !== 'practice') return
    const target = SECTIONS.find((s) => s.id === intent.view)?.id
    if (target) setSection(target)
    setSub(intent)
    onConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent])

  return (
    <div className="space-y-4">
      <PageTabs
        items={SECTIONS}
        value={section}
        onChange={(id) => {
          // 专项练习 mounts afresh and would be filled in a second time.
          setSub((s) => (s?.practice ? null : s))
          setSection(id)
        }}
      />
      {section === 'topics' ? (
        <Topics intent={sub} />
      ) : section === 'mistakes' ? (
        <Mistakes intent={sub} />
      ) : (
        <Exports navigate={navigate} />
      )}
    </div>
  )
}
