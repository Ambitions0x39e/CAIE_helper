import { useState } from 'react'
import { downloadSource, setDownloadSource } from '../../lib/commands'
import type { DownloadSource } from '../../lib/types'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { SOURCES } from '../download'
import { Row, SubPage } from './SubPage'

export function DownloadView({ onBack }: { onBack: () => void }) {
  const [source, setSource] = useState<DownloadSource>(downloadSource)

  const change = (s: DownloadSource) => {
    setSource(s)
    setDownloadSource(s)
  }

  return (
    <SubPage title="下载" onBack={onBack}>
      <div className="rounded-ui border border-hairline bg-panel">
        <Row label="默认下载源">
          <SegmentedStrip items={SOURCES} value={source} onChange={change} />
        </Row>
      </div>
    </SubPage>
  )
}
