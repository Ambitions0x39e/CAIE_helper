import { useEffect, useState } from 'react'
import { api } from '../../lib/bridge'
import { Button } from '../../ui/Button'
import { notify } from '../../ui/Toast'
import { Row, SubPage } from './SubPage'

const CACHES = [
  { id: 'ms', label: 'Mark scheme 解析' },
  { id: 'topics', label: '题目分类' },
  { id: 'gt', label: '分数线' },
  { id: 'questions', label: '看题' },
] as const

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function CacheView({ onBack }: { onBack: () => void }) {
  const [sizes, setSizes] = useState<Record<string, number> | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)

  const load = () =>
    api()
      .then((a) => a.cache_sizes())
      .then(setSizes)
      .catch(() => setSizes({}))

  useEffect(() => {
    load()
  }, [])

  const clear = async (id: string) => {
    setConfirm(null)
    const r = await (await api()).clear_cache(id)
    notify(r.success ? 'ok' : 'bad', r.success ? '已清除' : (r.error ?? '清除失败'))
    load()
  }

  return (
    <SubPage title="缓存" onBack={onBack}>
      <div className="rounded-ui border border-hairline bg-panel">
        {CACHES.map((c) => (
          <Row key={c.id} label={c.label}>
            <div className="flex items-center gap-3">
              <span className="text-caption tabular-nums text-muted">
                {sizes === null ? '—' : size(sizes[c.id] ?? 0)}
              </span>
              {confirm === c.id ? (
                <>
                  <span className="text-caption text-bad">确定清除？</span>
                  <Button onClick={() => clear(c.id)}>确认</Button>
                  <Button onClick={() => setConfirm(null)}>取消</Button>
                </>
              ) : (
                <Button onClick={() => setConfirm(c.id)} disabled={!sizes?.[c.id]}>
                  清除
                </Button>
              )}
            </div>
          </Row>
        ))}
      </div>
    </SubPage>
  )
}
