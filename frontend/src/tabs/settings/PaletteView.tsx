import { useState } from 'react'
import { type EmptyMode, emptyMode, setEmptyMode } from '../../lib/commands'
import { SegmentedStrip } from '../../ui/SegmentedStrip'
import { Row, SubPage } from './SubPage'

const MODES = [
  { id: 'plain', label: '只有输入框' },
  { id: 'frequent', label: '常用命令' },
] as const satisfies readonly { id: EmptyMode; label: string }[]

export function PaletteView({ onBack }: { onBack: () => void }) {
  const [mode, setMode] = useState<EmptyMode>(emptyMode)

  const change = (m: EmptyMode) => {
    setMode(m)
    setEmptyMode(m)
  }

  return (
    <SubPage title="命令面板" onBack={onBack}>
      <div className="rounded-ui border border-hairline bg-panel">
        <Row label="打开时显示">
          <SegmentedStrip items={MODES} value={mode} onChange={change} />
        </Row>
      </div>
    </SubPage>
  )
}
