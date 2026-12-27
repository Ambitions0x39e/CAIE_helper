import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import { paperDigit } from '../../lib/papers'
import type { DownloadSource, QueryEntry, SyllabusConfig } from '../../lib/types'
import { Button } from '../../ui/Button'
import { Skeleton } from '../../ui/Skeleton'
import { notify } from '../../ui/Toast'
import { SessionPicker } from './SessionPicker'
import type { Session } from './session'

function rowNote(entry: QueryEntry): string {
  if (entry.kind === 'gt') return '分数线'
  if (entry.kind === 'other') return '暂不支持'
  return ''
}

export function Request({ source }: { source: DownloadSource }) {
  const [session, setSession] = useState<Session | null>(null)
  const [syllabuses, setSyllabuses] = useState<SyllabusConfig[]>([])
  const [entries, setEntries] = useState<QueryEntry[] | null>(null)
  const [queriedSyllabus, setQueriedSyllabus] = useState<string | null>(null)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => {
    api()
      .then((a) => a.syllabuses())
      .then(setSyllabuses)
      .catch(() => setSyllabuses([]))
  }, [])

  /** digit -> paper name, for the syllabus this result was queried with.
   * Reading the picker instead would relabel an old result with a new
   * subject's names the moment the user changes the dropdown. */
  const typeNames = useMemo(() => {
    const s = syllabuses.find((x) => x.syllabus_id === queriedSyllabus)
    return new Map((s?.paper_types ?? []).map((p) => [p.digit, p.name]))
  }, [syllabuses, queriedSyllabus])

  /** QP entries grouped into columns, plus the ids shown as leaves under them. */
  const { columns, leftovers } = useMemo(() => {
    if (!entries) return { columns: [], leftovers: [] as QueryEntry[] }
    const present = new Set(entries.map((e) => e.paper_id))
    const nested = new Set<string>()
    const groups = new Map<string, QueryEntry[]>()

    for (const e of entries) {
      if (e.kind !== 'qp') continue
      const digit = paperDigit(e.paper_id)
      groups.set(digit, [...(groups.get(digit) ?? []), e])
      const ms = e.paper_id.replace('_qp_', '_ms_')
      if (present.has(ms)) nested.add(ms)
      if (e.has_insert) nested.add(e.paper_id.replace('_qp_', '_in_'))
    }

    return {
      columns: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)),
      leftovers: entries.filter((e) => e.kind !== 'qp' && !nested.has(e.paper_id)),
    }
  }, [entries])

  /** Every row that carries a checkbox: the QPs plus any loose gt. */
  const selectable = useMemo(
    () => (entries ?? []).filter((e) => e.kind === 'qp' || e.kind === 'gt'),
    [entries],
  )

  const runQuery = async () => {
    if (!session || busy) return
    setBusy(true)
    setLoading(true)
    setEntries(null)
    setPicked(new Set())
    setStatus('查询中…')
    try {
      const a = await api()
      const result = await a.query_session(session.syllabus, session.year, session.season)
      if (!result.success) {
        notify('bad', `查询失败：${result.error}`)
        setStatus(null)
        return
      }
      if (result.entries.length === 0) {
        setStatus('这个考季没有文件')
        return
      }
      setEntries(result.entries)
      setQueriedSyllabus(session.syllabus)
      setStatus(null)
    } catch (err) {
      notify('bad', String(err instanceof Error ? err.message : err))
      setStatus(null)
    } finally {
      setLoading(false)
      setBusy(false)
    }
  }

  const toggle = (paperId: string) => {
    const next = new Set(picked)
    if (!next.delete(paperId)) next.add(paperId)
    setPicked(next)
  }

  const setAll = (on: boolean) =>
    setPicked(on ? new Set(selectable.map((e) => e.paper_id)) : new Set())

  const batchDownload = async () => {
    const chosen = selectable.filter((e) => picked.has(e.paper_id))
    if (busy || chosen.length === 0) return
    setBusy(true)
    let ok = 0
    let skipped = 0
    const failed: string[] = []
    const warned: string[] = []
    const duplicates: string[] = []
    const done = new Set<string>()
    try {
      const a = await api()
      for (const [i, entry] of chosen.entries()) {
        if (entry.already_downloaded) {
          skipped++
          continue
        }
        setStatus(`下载中 ${i + 1}/${chosen.length} — ${entry.paper_id}`)
        // Only fetch the insert for rows that showed one.
        const dl = await a.download_paper(entry.paper_id, source, entry.has_insert)
        if (dl.success) {
          ok++
          done.add(entry.paper_id)
          if (dl.insert_error) {
            warned.push(`${entry.paper_id} 的 insert 没下到：${dl.insert_error}`)
          }
        } else if (dl.duplicate_of) {
          duplicates.push(`${entry.paper_id} 和 ${dl.duplicate_of}`)
        } else {
          failed.push(`${entry.paper_id}: ${dl.error}`)
        }
      }
    } catch (err) {
      failed.push(String(err instanceof Error ? err.message : err))
    } finally {
      setEntries((prev) =>
        prev?.map((e) =>
          done.has(e.paper_id) ? { ...e, already_downloaded: true } : e,
        ) ?? null,
      )
      setPicked(new Set())
      setStatus(
        `已下载 ${ok}/${chosen.length}` +
          (skipped ? ` · 跳过 ${skipped}` : '') +
          (duplicates.length ? ` · 重复 ${duplicates.length}` : '') +
          (failed.length ? ` · 失败 ${failed.length}` : ''),
      )
      // One line each, and only for what went wrong: the counts are already on
      // the status line, so a toast repeating them would say nothing new.
      if (failed.length > 0) {
        notify(
          'bad',
          failed.length === 1 ? failed[0] : `${failed.length} 份失败：${failed[0]}`,
        )
      } else if (duplicates.length > 0) {
        notify('warn', `${duplicates.join('、')} 是同一份卷子，只保留了前一份`)
      } else if (warned.length > 0) {
        notify(
          'warn',
          warned.length === 1 ? warned[0] : `${warned.length} 份的 insert 没下到`,
        )
      }
      setBusy(false)
    }
  }

  const Row = ({ entry, note }: { entry: QueryEntry; note: string }) => (
    <label className="flex min-h-6 items-center gap-2">
      <input
        type="checkbox"
        checked={picked.has(entry.paper_id)}
        onChange={() => toggle(entry.paper_id)}
      />
      <span className="min-w-0">
        <span
          className={`tabular-nums ${entry.already_downloaded ? 'font-medium text-ok' : ''}`}
          title={entry.already_downloaded ? '本地已有' : undefined}
        >
          {entry.paper_id}
        </span>{' '}
        <span className="text-caption text-muted">{note}</span>
      </span>
    </label>
  )

  return (
    <div className="space-y-5">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <SessionPicker keep="download.request" onChange={setSession} />
        </div>
        <Button tone="accent" onClick={runQuery} disabled={busy || !session} className="py-1!">
          查询
        </Button>
      </div>

      {(status || entries) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-5">
          <span className="text-caption text-muted">
            {status ??
              `${entries?.length ?? 0} 个文件，${selectable.length} 份可下载，已选 ${picked.size} 份`}
          </span>
          {entries && (
            <div className="ml-auto flex gap-2">
              <Button onClick={() => setAll(true)}>全选</Button>
              <Button onClick={() => setAll(false)}>清空</Button>
              <Button tone="accent" onClick={batchDownload} disabled={busy || picked.size === 0}>
                批量下载
              </Button>
            </div>
          )}
        </div>
      )}

      {loading && <Skeleton />}

      {entries && columns.length > 0 && (
        // One column per paper number, all of them across if they fit.
        //
        // `auto-fit` and a column narrow enough to hold an id: the papers of a
        // syllabus belong on one row, and 11rem is what one costs. `auto-fill`
        // at 15rem picked three fat columns out of the same width and dropped
        // Paper 4 onto a row of its own — the subject name survived, and the
        // shape of the set did not. Empty tracks collapse under `auto-fit`, so
        // a syllabus with three papers still spreads across the full width.
        //
        // Every column's header shares a row via `subgrid`, so they all end up
        // as tall as the tallest and the paper lists start on one baseline.
        // Alignment comes out of a layout pass rather than out of measuring
        // text: no per-character width estimate, no line count to pick, and
        // nothing to recompute on resize.
        <div
          className="grid gap-5"
          style={{
            gridTemplateColumns: 'repeat(auto-fit, minmax(11rem, 1fr))',
            gridTemplateRows: 'auto auto',
          }}
        >
          {columns.map(([digit, qps]) => (
            <div
              key={digit}
              className="row-span-2 grid gap-y-2 border-t border-hairline pt-4"
              style={{ gridTemplateRows: 'subgrid' }}
            >
              {/* The number on its own line and the name under it, wrapping as
                  far as it needs: a column is narrower than the longest names
                  ("Planning, Analysis and Evaluation"). */}
              <div>
                <div className="whitespace-nowrap text-section font-semibold">Paper {digit}</div>
                {typeNames.get(digit) && (
                  <div className="text-caption text-muted">{typeNames.get(digit)}</div>
                )}
              </div>
              {/* The MS and the insert are named on the QP's row and carry no
                  checkbox: `download(insert=true)` fetches the three together. */}
              <div className="space-y-1">
                {qps.map((entry) => {
                  const ms = entry.paper_id.replace('_qp_', '_ms_')
                  const hasMs = entries.some((e) => e.paper_id === ms)
                  return (
                    <Row
                      key={entry.paper_id}
                      entry={entry}
                      note={(hasMs ? 'MS' : '没有 MS') + (entry.has_insert ? ' · Insert' : '')}
                    />
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {entries && leftovers.length > 0 && (
        <div className="space-y-1 border-t border-hairline pt-4">
          {leftovers.map((entry) =>
            entry.kind === 'gt' ? (
              <Row key={entry.paper_id} entry={entry} note={rowNote(entry)} />
            ) : (
              <div key={entry.paper_id} className="flex h-6 items-center gap-1 pl-6 text-muted">
                <span className="tabular-nums">{entry.paper_id}</span>
                <span className="text-caption">{rowNote(entry)}</span>
              </div>
            ),
          )}
        </div>
      )}
    </div>
  )
}
