/** Shapes the Python side returns, i.e. `model_dump(mode="json")` of the
 * Pydantic models in `core/` and `modules/`.
 *
 * ponytail: hand-mirrored, so nothing stops these drifting from the models
 * they describe — rename a field in Python and TypeScript keeps compiling
 * against the old name. Four shapes is small enough to re-read; once this file
 * covers roughly twenty, generate it instead (`model_json_schema()` on the
 * Python side into `json-schema-to-typescript`) rather than keep proof-reading.
 */

import type { ErrorType, MarkDetail } from '../tabs/mark/types'

// -- core.config_store -------------------------------------------------------

/** `PaperType` — which grading path a paper takes, when it is known up front. */
export type PaperType = 'mcq' | 'math' | 'physics'

export interface PaperTypeConfig {
  digit: string
  name: string
  /** null means "not recorded" — the Mark tab asks the user. */
  grading: PaperType | null
}

export interface SyllabusConfig {
  syllabus_id: string
  name: string
  paper_types: PaperTypeConfig[]
}

// -- core.models -------------------------------------------------------------

/** One past paper in the library: its files. Scores are `Sitting`s. */
export interface PaperRecord {
  paper_id: string
  qp_path: string
  ms_path: string
  sent_to_gn: boolean
}

/** One scored attempt at a paper or an export. */
export interface Sitting {
  sitting_id: string
  kind: 'paper' | 'practice' | 'mistakes'
  /** The paper_id for `kind === 'paper'`, otherwise the export_id. */
  source: string
  title: string
  /** ISO 8601 with a UTC offset, which differs between sittings. */
  done_at: string
  score_raw: number
  score_total: number
  /** Questions that were not graded, `"9702_s25_qp_21:Q3a"`. */
  missing: string[]
  answer_path: string
  /** Computed field. */
  percentage: number
  /** Computed field: something is in `missing`. */
  partial: boolean
}

export interface MistakeRecord {
  paper_id: string
  question_id: string
  topic_id: string | null
  topic_name: string | null
  score: number
  max_score: number
  comment: string
  timestamp: string
}

/** One of `weak_topics`. */
export interface WeakTopic {
  topic_id: string
  topic_name: string | null
  /** The share of its marks lost, 0 to 1. */
  loss_rate: number
}

/** One graded question of `sitting()`. */
export interface SittingQuestion {
  paper_id: string
  question_id: string
  topic_id: string | null
  topic_name: string | null
  error_type: ErrorType | null
  score: number
  max_score: number
  comment: string
  marks: MarkDetail[]
  /** False for a question known only from its mistake row. */
  editable: boolean
}

/** `sitting` — one sitting, its questions and what can be opened from it. */
export interface SittingDetail {
  sitting: Sitting
  questions: SittingQuestion[]
  /** Keyed by paper_id; null when the paper has no topic list. */
  topics: Record<string, Record<string, string> | null>
  /** The files on disk for each paper the library has. */
  papers: Record<string, PdfKind[]>
  has_answer: boolean
}

/** What `edit_sitting` changes; a field left out is left alone. */
export interface SittingChange {
  /** `YYYY-MM-DD`. */
  day?: string
  score_raw?: number
  score_total?: number
}

/** What `edit_question` changes; a field left out is left alone, and a null
 * `topic_id` or `error_type` clears it. */
export interface QuestionChange {
  score?: number
  topic_id?: string | null
  error_type?: ErrorType | null
}

// -- modules.downloader ------------------------------------------------------

export type QueryKind = 'qp' | 'gt' | 'other'
export type QuerySeason = 'm' | 's' | 'w'
/** Capitalised exactly as the Python Literal spells them — these strings go
 * straight into DownloadRequest, which is strict. */
export type DownloadSource = 'CIEFrank' | 'PapaCambridge'

export interface QueryEntry {
  paper_id: string
  kind: QueryKind
  already_downloaded: boolean
  /** Only ever true on a `qp` entry: the session also lists its `_in_` insert. */
  has_insert: boolean
}

export interface QueryResult {
  success: boolean
  entries: QueryEntry[]
  error: string | null
}

export interface DownloadResult {
  success: boolean
  paper_id: string
  qp_path: string | null
  ms_path: string | null
  error: string | null
  /** Only a `download(insert=true)` fills these. Both null = paper has no insert. */
  insert_path: string | null
  /** Set when the insert should have been fetchable but wasn't. `success` stays
   * true — QP+MS are on disk — so this is a warning, not a failure. */
  insert_error: string | null
  /** The variant already on disk this QP is a copy of; `success` is false. */
  duplicate_of: string | null
}

// -- core.gt_parser ----------------------------------------------------------

export interface GradeThreshold {
  option: string
  max_weighted: number
  /** Two-digit component numbers, e.g. ["11", "21"] — not full paper ids. */
  components: string[]
  /** grade -> mark, e.g. { "A*": 180, A: 165 }. */
  thresholds: Record<string, number>
}

/** `parse_gt` returns a GTDocument flattened next to a `success` flag. */
export type GTResult =
  | { success: true; syllabus_id: string; session: string; options: GradeThreshold[] }
  | { success: false; error: string }

/** The grade lines drawn on the trend chart. */
export const GRADE_LINES = ['A*', 'A', 'B', 'C'] as const
export type GradeLine = (typeof GRADE_LINES)[number]

/** Each line's height on the grade scale; `modules.grade_lines.LEVELS`. */
export const GRADE_LEVELS: Record<GradeLine, number> = { 'A*': 4, A: 3, B: 2, C: 1 }
/** Full marks on the grade scale; `modules.grade_lines.TOP`. */
export const GRADE_TOP = 5

/** `grade_lines` — one paper's boundaries as percentages of its maximum, and
 * its score on the grade scale. */
export interface GradePoint {
  lines: Partial<Record<GradeLine, number>>
  position: number | null
}

/** `modules.progress.Progress` — the rank-sum verdict on one component. */
export interface Progress {
  early: number
  late: number
  early_median: number
  late_median: number
  w: number
  p: number
  improved: boolean
}

/** `trend` — the chart's points, and the verdict when they are one component's. */
export interface Trend {
  points: Record<string, GradePoint>
  progress: Progress | null
}

// -- modules.mailer ----------------------------------------------------------

export interface MailResult {
  success: boolean
  paper_id: string
  recipient: string | null
  error: string | null
}

/** The shape every operation-style call returns. */
export interface SimpleResult {
  success: boolean
  error?: string | null
}

export type PdfKind = 'qp' | 'ms'

/** A save-dialog call. `cancelled` is a normal outcome, not a failure —
 * nothing is written until a destination is picked. */
/** An export record as `exports()` lists it — the snapshot left out. */
export interface ExportRecord {
  export_id: string
  kind: 'practice' | 'mistakes'
  title: string
  created_at: string
  questions: { paper_id: string; question_id: string }[]
  question_count: number
}

export interface SaveResult {
  success: boolean
  path?: string
  cancelled?: boolean
  error?: string | null
}
