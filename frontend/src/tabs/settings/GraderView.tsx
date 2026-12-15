import { useEffect, useState } from 'react'
import { api } from '../../lib/bridge'
import { Button } from '../../ui/Button'
import { notify } from '../../ui/Toast'
import { TextInput } from '../../ui/TextInput'
import { Row, SubPage } from './SubPage'

/** `GraderConfig.dpi`'s bounds. */
const MIN_DPI = 72
const MAX_DPI = 600
/** `GraderConfig.concurrency`'s bounds. */
const MIN_CONCURRENCY = 1
const MAX_CONCURRENCY = 16

const inRange = (v: string, min: number, max: number) =>
  Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max

export function GraderView({ onBack }: { onBack: () => void }) {
  const [key, setKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('qwen3.6-flash')
  const [dpi, setDpi] = useState('200')
  const [thinking, setThinking] = useState(false)
  const [concurrency, setConcurrency] = useState('4')
  const [configured, setConfigured] = useState(false)

  useEffect(() => {
    api()
      .then((a) => a.grader_settings())
      .then((s) => {
        setConfigured(Boolean(s.configured))
        setBaseUrl(s.base_url ?? '')
        if (s.model) setModel(s.model)
        if (s.dpi) setDpi(String(s.dpi))
        setThinking(Boolean(s.enable_thinking))
        if (s.concurrency) setConcurrency(String(s.concurrency))
      })
      .catch(() => undefined)
  }, [])

  const save = async () => {
    const r = await (await api()).save_grader_settings(
      key, baseUrl, model, Number(dpi), thinking, Number(concurrency),
    )
    notify(r.success ? 'ok' : 'bad', r.success ? '已保存' : (r.error ?? '保存失败'))
    if (r.success) setConfigured(true)
  }

  const valid =
    inRange(dpi, MIN_DPI, MAX_DPI) && inRange(concurrency, MIN_CONCURRENCY, MAX_CONCURRENCY)

  return (
    <SubPage title="Grader API" onBack={onBack}>
      <div className="rounded-ui border border-hairline bg-panel">
        <Row label="API Key">
          <TextInput
            type="password"
            value={key}
            onChange={setKey}
            placeholder={configured ? '已配置' : '未配置'}
          />
        </Row>
        <Row label="Base URL"><TextInput value={baseUrl} onChange={setBaseUrl} /></Row>
        <Row label="Model" hint="需支持图片输入的视觉/多模态模型">
          <TextInput value={model} onChange={setModel} />
        </Row>
        <Row label="识图 DPI">
          <TextInput
            type="number"
            min={MIN_DPI}
            max={MAX_DPI}
            step={1}
            className="w-24"
            value={dpi}
            onChange={setDpi}
          />
        </Row>
        <Row label="思考模式">
          <input
            type="checkbox"
            checked={thinking}
            onChange={(e) => setThinking(e.target.checked)}
            aria-label="思考模式"
          />
        </Row>
        <Row label="批改并发数">
          <TextInput
            type="number"
            min={MIN_CONCURRENCY}
            max={MAX_CONCURRENCY}
            step={1}
            className="w-24"
            value={concurrency}
            onChange={setConcurrency}
          />
        </Row>
      </div>
      <Button tone="accent" onClick={save} disabled={(!key && !configured) || !valid}>保存</Button>
    </SubPage>
  )
}
