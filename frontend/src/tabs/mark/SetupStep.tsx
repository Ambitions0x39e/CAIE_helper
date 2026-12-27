import { useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/bridge'
import { PARSE_JOB, onJobEvent } from '../../lib/jobs'
import { comparePaperIds, syllabusIdOf } from '../../lib/papers'
import type { PaperRecord, PaperType } from '../../lib/types'
import { Button } from '../../ui/Button'
import { Select } from '../../ui/Select'
import { StepButton } from '../../ui/StepButton'
import { TextInput } from '../../ui/TextInput'
import { notify } from '../../ui/Toast'
import { type Run, parse as startParse, why } from './run'
import { type ParseProgress, begin, nextProgress, parseSteps } from './stage'
import { storedAnswer } from './state'
import type { Analysis } from './types'

type Source = 'downloaded' | 'upload'

/** A labelled radio in one of the two rows at the top of the step. */
function Radio<T extends string>({
  name,
  value,
  current,
  onChange,
  label,
}: {
  name: string
  value: T
  current: T
  onChange: (v: T) => void
  label: string
}) {
  return (
    <label className="flex items-center gap-1.5 text-body">
      <input
        type="radio"
        name={name}
        checked={current === value}
        onChange={() => onChange(value)}
      />
      {label}
    </label>
  )
}

function fileName(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop() ?? ''
}

/** What a finished parse got out of the two PDFs, in one line. */
function parsedSummary(a: Analysis): string {
  const total = Object.keys(a.questions ?? {}).length
  const answer = a.total_pages
    ? `；答卷 ${a.total_pages} 页，定位到 ${a.matched?.length ?? 0}/${total} 题`
    : ''
  return `已解析 ${a.paper_id}：${total} 题，满分 ${a.total_marks}${answer}`
}

export function SetupStep({
  run,
  wanted,
}: {
  run: Run
  /** The paper to start on; '' leaves the choice open. */
  wanted: string
}) {
  const { analysis } = run
  /** Null until the library has been read. */
  const [papers, setPapers] = useState<PaperRecord[] | null>(null)
  /** Why it could not be; '' when it could. */
  const [unread, setUnread] = useState('')
  const [source, setSource] = useState<Source>('downloaded')
  const [syllabus, setSyllabus] = useState('')
  const [paperId, setPaperId] = useState('')
  const [paperType, setPaperType] = useState<PaperType>('math')
  const [recorded, setRecorded] = useState<{ path: string; type: PaperType | null }>({
    path: '',
    type: null,
  })
  const [uploadPath, setUploadPath] = useState('')
  const [startPage, setStartPage] = useState('')
  const [answerPath, setAnswerPath] = useState('')
  const [graderReady, setGraderReady] = useState(true)
  const [busy, setBusy] = useState(false)
  const [cached, setCached] = useState(false)
  const [progress, setProgress] = useState<ParseProgress>(() => begin(false))

  useEffect(() => {
    api()
      .then((a) => a.papers())
      .then((list) => {
        const usable = list.filter((p) => p.ms_path)
        setPapers(usable)
        setUnread('')
        if (wanted === '') return
        // A sitting spells the id in lowercase; the library row may not.
        const row = usable.find((p) => p.paper_id.toLowerCase() === wanted.toLowerCase())
        if (row) {
          setSyllabus(syllabusIdOf(row.paper_id))
          setPaperId(row.paper_id)
        } else setSource('upload')
      })
      .catch((err) => setUnread(`读不了卷子：${why(err)}`))
    api()
      .then((a) => a.grader_settings())
      .then((s) => setGraderReady(s.configured))
      .catch(() => setGraderReady(false))
  }, [wanted])

  // Subscribed for the component's life rather than per run: the parse pushes
  // its first progress event before start_analysis has even returned.
  useEffect(
    () =>
      onJobEvent((e) => {
        setProgress((p) => nextProgress(p, e))
        if (e.type === 'ms_cache') setCached(e.cached)
        else if (e.type === 'scan') {
          if (!e.ok) notify('bad', `答卷分析失败：${e.error}`)
        } else if (e.type === 'analysis') {
          notify('ok', parsedSummary(e as unknown as Analysis))
        } else if (e.type === 'error' && e.job === PARSE_JOB) {
          setProgress((p) => ({ ...p, failed: true }))
          notify('bad', `解析失败：${e.message}`)
        } else if (e.type === 'finished' && e.job === PARSE_JOB) setBusy(false)
      }),
    [],
  )

  /** Subject first, then the papers under it: a subject with forty papers
   * should not bury one with two. */
  const codes = useMemo(
    () => [...new Set((papers ?? []).map((p) => syllabusIdOf(p.paper_id)))].sort(),
    [papers],
  )
  const filtered = useMemo(
    () =>
      (papers ?? [])
        .filter((p) => syllabusIdOf(p.paper_id) === (syllabus || codes[0]))
        .map((p) => p.paper_id)
        .sort(comparePaperIds),
    [papers, syllabus, codes],
  )

  const chosenId = filtered.includes(paperId) ? paperId : (filtered[0] ?? '')
  const chosen = papers?.find((p) => p.paper_id === chosenId)
  const msPath = source === 'upload' ? uploadPath : (chosen?.ms_path ?? '')

  /** The answer paper this step will parse: the one just picked, or — after a
   * reload — the one the stored analysis was made against. The analysis lives
   * on the Python side and outlives the page, so the file the user chose has
   * to be read back off it rather than left in local state that does not. */
  const answerPdf = answerPath || storedAnswer(run, source === 'upload' ? null : chosenId)

  // A component the syllabus config records takes its grading path from there;
  // the radios are only for one it does not. Keyed by path so an answer that
  // lands after the pick has moved on is never applied to the wrong paper.
  useEffect(() => {
    if (!msPath) return
    let current = true
    api()
      .then((a) => a.grading_type(msPath))
      .catch(() => null)
      .then((type) => {
        if (current) setRecorded({ path: msPath, type })
      })
    return () => {
      current = false
    }
  }, [msPath])
  const known = msPath !== '' && recorded.path === msPath
  const type = known && recorded.type ? recorded.type : paperType
  const isMcq = type === 'mcq'
  const canParse = !busy && known && (isMcq || graderReady)

  const pick = async (set: (p: string) => void) => {
    const p = await (await api()).pick_pdf()
    if (p) set(p)
  }

  const parse = async (force: boolean) => {
    setBusy(true)
    setProgress(begin(answerPdf !== ''))
    const page = Number(startPage)
    // Ahead of the call: a cached parse can land before it returns.
    const refused = startParse(source === 'upload' ? null : chosenId)
    try {
      const r = await (await api()).start_analysis(
        msPath,
        type,
        answerPdf || null,
        startPage !== '' && Number.isFinite(page) ? page : null,
        force,
      )
      if (r.success) return
      notify('bad', `解析失败：${r.error ?? ''}`)
    } catch (err) {
      notify('bad', `解析失败：${why(err)}`)
    }
    refused()
    setProgress((p) => ({ ...p, failed: true }))
    setBusy(false)
  }

  return (
    <div className="space-y-5">
      <div className="text-section font-semibold">选择试卷和答卷</div>

      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-5">
          <Radio
            name="ms-source"
            value="downloaded"
            current={source}
            onChange={setSource}
            label="已下载的试卷"
          />
          <Radio
            name="ms-source"
            value="upload"
            current={source}
            onChange={setSource}
            label="上传 PDF"
          />
        </div>

        {source === 'downloaded' ? (
          unread ? (
            <div className="text-body text-bad">{unread}</div>
          ) : papers === null ? null : papers.length === 0 ? (
            <div className="text-body text-muted">
              已下载的试卷里没有带 Mark Scheme 的
            </div>
          ) : (
            <div className="flex items-end gap-3">
              <Select
                className="w-40 shrink-0"
                label="科目代码"
                value={syllabus || codes[0]}
                onChange={(v) => {
                  setSyllabus(v)
                  setPaperId('')
                }}
                options={codes.map((c) => ({ value: c, label: c }))}
              />
              <Select
                className="min-w-0 flex-1"
                label="试卷"
                value={chosenId}
                onChange={setPaperId}
                options={filtered.map((id) => ({ value: id, label: id }))}
              />
            </div>
          )
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => pick(setUploadPath)}>
              选择 MS PDF
            </Button>
            <span className="min-w-0 flex-1 truncate text-caption text-muted">
              {uploadPath ? fileName(uploadPath) : '未选择文件'}
            </span>
          </div>
        )}

        {known && recorded.type === null && (
          <div className="flex flex-wrap items-center gap-5">
            <Radio
              name="paper-type"
              value="mcq"
              current={paperType}
              onChange={setPaperType}
              label="MCQ"
            />
            <Radio
              name="paper-type"
              value="math"
              current={paperType}
              onChange={setPaperType}
              label="Structured / Math"
            />
            <Radio
              name="paper-type"
              value="physics"
              current={paperType}
              onChange={setPaperType}
              label="Physics"
            />
          </div>
        )}

        {!isMcq && (
          <label className="block w-50">
            <span className="block text-caption text-muted">MS 起始页</span>
            <TextInput
              value={startPage}
              onChange={setStartPage}
              placeholder="自动"
              inputMode="numeric"
              className="mt-1 w-full"
            />
          </label>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => pick(setAnswerPath)}>
            {isMcq ? '选择批注过的 QP' : '选择答卷 PDF'}
          </Button>
          <span className="min-w-0 flex-1 truncate text-caption text-muted">
            {answerPdf ? fileName(answerPdf) : '未选择文件'}
          </span>
        </div>

        {/* Stays on the page rather than going out as a toast: it is the
            standing reason the button below is dead, not news. */}
        {!isMcq && !graderReady && (
          <div className="text-caption text-warn">还没配置 Grader API</div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {/* The steps stand there for the whole run rather than going out as a
              toast: a cold parse is minutes of VL calls, and a message that
              takes itself away after four seconds leaves a greyed-out button
              as the only sign of life — which looks exactly like a hang. */}
          <StepButton
            running={busy}
            steps={parseSteps(progress)}
            failed={progress.failed}
            onClick={() => parse(false)}
            disabled={!canParse}
          >
            {answerPdf && !isMcq ? '解析 Mark Scheme 和答卷' : '解析 Mark Scheme'}
          </StepButton>
          {analysis?.ready && cached && !busy && (
            <span className="ml-auto flex items-center gap-2 text-caption text-muted">
              用的是缓存结果
              <Button onClick={() => parse(true)} disabled={!canParse}>
                重新解析
              </Button>
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
