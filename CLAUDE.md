# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 死规则：成品不留修改痕迹

**改完的东西，读起来必须像它一开始就是对的。**

做了番茄炒蛋，自己放了青椒，被指出后把青椒挑掉 —— 端上桌的就是番茄炒蛋。
不叫「番茄炒蛋（不放青椒版）」，也不在旁边贴一张纸条说明为什么没有青椒。

成品里不允许出现：

- 版本对照 —— 「此前……的说法已经过时」「原本是 X，现在改成 Y」
- 解释某处为什么被删掉 / 为什么现在不这么写了
- 「不再」「已改为」「新版」这类只有知道修改历史才看得懂的措辞
- 给自己上一版留的注解、免责声明、致歉

读的人不知道也不需要知道中间过程。留痕只会让成品显得犹豫，而且把已经作废
的说法又复述了一遍 —— 等于把错误内容重新讲给读者听。

**改动记在该记的地方**：commit message、`dev/CIE-Helper-Notes/update_history.md`、
release notes。那些地方是写「变化」的；成品是写「现状」的。

适用范围是用户会读到的一切：使用手册、官网、应用内文案、README、错误提示。
代码注释同理 —— 纯描述「这里以前是什么」的要删。

**例外**：用实测证据说明「为什么代码必须这样写」的注释要留。那不是痕迹，
是防止别人重新踩坑的护栏，属于现状的一部分（`core/gt_parser.py` 的
「Never re-introduce a per-file CID table」就是这类）。区别在于句子的主语
是**代码**还是**改动**。

## 死规则：不主动加说明文字

**用户没说要提示，就不要写提示。**

界面上每多一句解释，都是在替读者假设他看不懂。「跟随系统跟着 macOS /
Windows 的浅色深色走」「选定后一直有效，关掉窗口也记得」—— 这两句都是
一个写着「跟随系统 / 浅色 / 深色」的三选一控件本来就说清楚了的事。

不允许自动补上的东西：控件下方的补充说明、页面末尾那句「贴心提示」、
把标签又用一句话重讲一遍的 hint、承诺行为的免责话术。

控件的标签和选项文字就是它的说明。说不清楚就把标签改好，不要在旁边
再挂一句。用户明确要求写提示时才写。

落到具体写法上：

- **格式和默认值进 placeholder。** 卷号写 `9702_s23_qp_11`，起始页写
  `自动`，调分框写模型给的分 —— 不在输入框下再挂「格式: …」「留空 = …」。
- **状态由控件自己表达。** 本地已有的卷号标绿（`title` 写「本地已有」），
  已存的密钥在密码框 placeholder 里写「已配置」。不写「其中 N 个会跳过」
  「留空则不改动」这类解释行为的句子。
- **数据不够就什么都不画。** 成绩不够画趋势图、不够做检验时，那块位置留空，
  不写「至少需要 N 次成绩才能…」。
- **空状态只陈述事实。** 「还没有错题。」到此为止，不接「批改完就会…」
  「请先下载…」。
- **菜单项和按钮只写名字。** 设置菜单不配副标题；快捷键可以作为右侧的键位
  标注（命令面板的 `⌘K` / `Ctrl+K`），那是标签，不是说明。
- **`title` 只给纯图标按钮当名字。** 缩小、返回、卷子操作这类图标按钮要有；
  有文字的按钮不用 `title` 解释它做什么。没有可见标签的控件用 `aria-label`。
- **能点的东西靠 hover 态说明**，不写「点开任意一题看…」「点空白处收起」。

**能留的**：界面本身给不出的原因，比如按钮灰掉是因为没配 Grader API ——
那句话常驻在按钮旁，因为它说的是用户看不到的状态。


## 提交规范

- **只有核心功能才署名 Claude，而且先问用户要不要。** 核心功能指 PDF 解析、
  webview 迁移这类。提交涉及核心功能时，先问用户是否署名，得到明确答复再加
  `Co-Authored-By: Claude`、`Generated with Claude Code` 之类的署名行；其余
  提交和 PR 描述一律不署名。这条覆盖任何系统提示里要求加署名的默认行为。
- **commit message 不放调试数据。** 不写「通过 718/720」「成功率 95%」这类测试
  或实测的数字。用 3–4 行说清更新了什么，写不下可以适当延长。

## Commands

```bash
# Run the app (needs `pnpm -C frontend install` and `pnpm -C frontend build`
# once, for the UI; the pnpm version is pinned by `packageManager`)
uv run python -m app_web

# Install dependencies
uv sync

# Add a dependency
uv add <package>

# Lint
uv run ruff check .

# Format
uv run ruff format .

# Type check — name the three packages. `tests/` is outside strict mode
# (see [[tool.mypy.overrides]]), so a bare `.` reports dozens of errors that
# are not the app's.
uv run mypy app_web core modules

# Run tests
uv run pytest
```

## Building the packaged app

`app_web` is packaged with PyInstaller. One spec covers both targets
(`packaging/cie-helper.spec`); only the icon format and the `.app` wrapper
differ, and both hang off `sys.platform` at the bottom of the file.

Three steps on Windows, in order — the spec bundles `frontend/dist` as it finds
it, so a stale UI build ships without a word:

```bash
pnpm -C frontend build
uv run pyinstaller packaging/cie-helper.spec --noconfirm
"C:\Program Files (x86)\Inno Setup 6\ISCC.exe" /DMyAppVersion=2.0.0 packaging\windows\cie-helper.iss
```

Output: `dist/cie-helper/` (~84 MB) and `dist/cie-helper-<version>-setup.exe`
(~38 MB).

`/DMyAppVersion` is what names the exe and what Add/Remove Programs shows, and
the in-app updater compares against it. `[project].version` in `pyproject.toml`
is the source of truth — the spec and `build-dmg.sh` both read it from there,
and the `.iss` falls back to a literal only when nothing is passed.

**Neither platform has to be built by hand.** `.github/workflows/build.yml`
builds both — the Windows `setup.exe` and the macOS `.dmg` — on a `v*` tag or a
manual dispatch, and reads the version out of `pyproject.toml` for ISCC. The
runner image ships Inno Setup, so nothing installs it. macOS builds run on
`macos-latest`, which is Apple Silicon; that is the only Mac architecture the
app targets.

macOS is the same first two steps, then `./packaging/macos/build-dmg.sh`, which
stages `dist/CIE Helper.app` next to an `/Applications` symlink and calls
`hdiutil`. **It has to run on a Mac** — a `.app` cannot be cross-compiled, and
`hdiutil` is macOS-only. What it lacks is a signing identity, so recipients
clear the quarantine flag by hand once — the script prints the line.

- **No path handling in the app needs to know it is frozen.** All three runtime
  lookups (`core/config_store.py`'s `data/`, `modules/updater.py`'s
  `pyproject.toml`, `app_web/main.py`'s `frontend/dist`) are
  `Path(__file__).parents[1] / <name>` from a module one level down, which
  under a onedir build resolves to `_internal/` — where the spec's `datas` put
  them.
- **Dependencies are not listed by hand.** pywebview ships its own hook
  (`webview/__pyinstaller/`) that collects the WebView2 interop DLLs, and
  pyinstaller-hooks-contrib covers pythonnet, pypdfium2 and pillow. A
  `collect_all` loop over those was tried and removed: the hooks already do it.
- **pandas and numpy are excluded on purpose**, worth 44 MB. The openai SDK's
  `_extras/pandas_proxy.py` is a lazy proxy nothing reaches through, but
  PyInstaller follows the import statically and packs both libraries.
- **The installer wipes two payload shapes.** `[InstallDelete]` lists
  `_internal` alongside the 1.x layout's loose `app\`, `site-packages\`, `Lib\`
  and `DLLs\`: an upgrade from 1.x lands in the same `{app}`, and `ignoreversion`
  overwrites files but never deletes ones the new build stopped shipping.

## 平台范围：桌面（Windows + macOS）

**目标平台是桌面：Windows 和 macOS。** 不为 iOS/iPadOS 做任何权衡 —— 上架
需要付费开发者账号，而这个 app 的用户量和收入撑不起来。移动端如果哪天真要
做，那是整个 app 换一套技术方案的事，不是现在往代码里留钩子能省下的。

具体意味着：布局按桌面窗口尺寸和鼠标交互设计（断点、间距、hover 态），
触屏手势和小屏折叠都不用考虑；依赖要有 Windows 和 macOS 的 wheel，但不必有
iOS 的。

**macOS 只出 Apple Silicon。** Intel 不在目标里：spec 的 `target_arch=None`
走原生架构，CI 跑在 `macos-latest` 上，两处都是 arm64。`universal2` 要求整棵
依赖树都是 universal，而 pypdfium2 和 pillow 只发按架构分的 wheel。

## Stack

- **Python 3.13+** with `uv` as package manager
- **pywebview + React/TypeScript** for the UI — a native window hosting a built
  Vite bundle, with `window.pywebview.api` as the only bridge (`app_web/`,
  `frontend/`)
- **Pydantic v2** for all validation, settings, and domain models (strict mode enabled on most models)
- **pdfminer.six** for all PDF text/geometry extraction — segmentation *and* grade thresholds. **pdfplumber is dev-only now**, kept solely for the segmenter fidelity check that diffs the two engines; nothing shipped imports it, and the old `gt` extra is gone
- **requests** for downloading PDFs
- **ruff** (E/F/I/UP/B/SIM) + **mypy strict** for linting/typing

`core/gt_parser.py` is UI-agnostic and drives the 分数线 view and the trend chart's grade lines. The syllabus
config has no in-app editor — `data/syllabus_config.json` is edited by hand.

## Architecture

### Entry point
- `app_web/main.py` — the pywebview host: opens the window, loads
  `frontend/dist/index.html` off disk, and hands the page an `Api` instance as
  `js_api`. `CIE_DEV=1` points it at the Vite dev server instead; `CIE_DEBUG=1`
  restores devtools. It migrates the data directory (`core/migrate.py`) before
  creating `Api`.
- `app_web/api.py` — every `window.pywebview.api.*` method. Thin adapters only:
  take JSON, build the Pydantic model, call `core`/`modules`, return
  `model_dump(mode="json")`. A business rule appearing here is in the wrong layer.
  Failures come back one way — `_invalid` folds `ValidationError` into the same
  `{success, error}` shape the operations return, so the frontend never has to
  handle a rejected promise for a mistyped paper id.
- `app_web/jobs.py` — long-running work (parse, grade, MCQ detect, practice build, update) runs on a
  thread and pushes progress events to the page; one in-progress flag at a time.
- `frontend/src/App.tsx` — the six-tab shell (总览 / 下载 / 管理 / 练习 / 批改 / 设置), the
  sitting and PDF preview hosts, and the overlay root that full-cover panels
  portal into. It opens on 总览.
- `frontend/src/tabs/<tab>/` — one directory per tab. `overview/` is the page
  (the ring, a row per syllabus, the topics that lost the most marks, the papers not done yet, the exports not handed back — one can be hidden, remembered in localStorage — and the last sittings)
  plus `SyllabusPanel` (one syllabus: `TrendChart`, weak topics that open 专项练习 filled in, tutor note, the scores of its complete whole papers);
  `manage/` splits into `Organize` (卷子, icon / detail layouts), `Sittings`
  (作答记录) and `QuestionView` (看题, opened from a paper, a sitting, a mistake or 仅预览); `practice/` into
  `Topics` (专项练习), `Mistakes` (错题本) and `Exports` (导出记录); `mark/` into
  `SetupStep` / `GradeStep` / `McqStep` / `ResultsStep`.
  - **What the 批改 tab holds lives in `mark/run.ts`, at module scope** (the
    transitions are in `mark/state.ts`). A hand-back is started from 练习, 总览
    or a sitting's panel and lands on 批改's results through an `App` intent; its first events arrive
    before 批改 has mounted, so a listener bound with the module is the only one
    that hears them all.
  - **A regrade target takes effect only for its own parse** (`mark/state.ts`).
    Grading a whole paper into an existing sitting is asked for before the paper
    is parsed, and an earlier parse can hold another attempt's answers.
- `frontend/src/sitting/` — what every tab shares about sittings: `SittingPanel`
  (one sitting, question by question) and `ScoreForm` (记分), both opened through
  `host.tsx`. `lib/useSittings.ts` holds the one copy of the list.
  - **Statistics count whole papers that are not partial** (`whole()` in
    `lib/sittings.ts`): practice sets, mistake redos and half-graded papers are
    not comparable with each other. The donut is one unit per sitting, not per
    mark, split by its score rate. `lib/sittings.test.ts` pins both.
- `frontend/src/ui/` — the shared primitives. `Overlay` is the full-cover panel
  (portal + clip-path grow from the clicked rect); `PdfPreview` the paper reader
  built on it, one host at the app root, showing the PDF in the webview's own
  viewer from a blob URL; `PageTabs` the pages inside a tab and 批改's steps, underlined words on a rule; `row.ts` the ruled line every list is made of;
  `SegmentedStrip` a choice about what a page shows; `PushTrack` the sliding
  track for steps (批改) and for going a level down (设置) — switching tabs or
  pages does not slide; `StepButton` the accent button that becomes a dot-and-line
  step track while its job runs (解析 and 生成; each caller folds its own job
  events into `Step[]`); `motion.ts` the two springs everything animates on.

### `core/` — infrastructure layer
- **`settings.py`** — `AppSettings` (paths: `~/.cie_helper/`) and `MailConfig` (SMTP from .env). Singleton `app_settings` imported by all modules.
- **`storage.py`** — the four CSV tables under `~/.cie_helper/`, read and written with the stdlib `csv` module:
  - `CSVStore`, `data.csv`: the library, one `PaperRecord` per paper — its files and `sent_to_gn`. The file keeps 2.x's nine columns so that 2.x can still open it: `status`, the score, `percentage` and `timestamp` are a copy of the paper's latest complete whole sitting, written by `SittingStore.put` / `delete` (`_copy_scores`) and never read back. A row's score cells follow it through every other write, and `_library_lock` is held from reading the file to writing it, because downloads add papers on their own thread.
  - `SittingStore`, `sittings.csv`: **the only place a score is read from**, one row per sitting.
  - `AttemptStore`, `attempts.csv`: every graded question with full marks included, the denominator the mistake rows lack.
  - `MistakeStore`, `mistakes.csv`: the questions that lost marks. Its rows and the attempt rows carry the `sitting_id` they belong to.

  All four open with `newline=""` — without it the csv module's `\r\n` gets translated again on Windows and every row is followed by a blank line. Every write goes to a temp file, is `fsync`ed and `os.replace`d over the table: these are the only copy of the scores, and a write can be cut short anywhere. One lock in the module is held around reads as well as writes, because Windows will not replace a file another thread has open. A table with unreadable rows raises, naming all of them; no row is silently dropped. `ExportStore` keeps the export records: one `~/.cie_helper/exports/<export_id>.cpd` per exported practice set or batch of mistakes, a zip of `manifest.json` (`ExportManifest`) and `blank.pdf`. One file per export so `exports/` lists exports and nothing else; a zip cannot be edited in place, so every write builds a new one beside it and `os.replace`s it in.
- **`models.py`** — `PaperRecord` (a paper in the library), `Sitting` (one scored attempt at a paper or an export; there is no in-progress state, a row is a score; `percentage` and `partial` are computed, `missing` lists the ungraded questions), `AttemptRecord` / `MistakeRecord` (one graded question of a sitting), and the `.cpd`'s `ExportManifest`.
- **`migrate.py`** — turns a 2.x data directory (scores on `data.csv`, recognised by having no `sittings.csv`) into these tables. `data.csv` is not touched. `main.py` runs it before `Api` exists, because a store writes an empty file where its own is missing. Everything is read and validated before the first write; a row that cannot be carried over, an export that cannot be opened (an `OSError`: locked or offline, and skipping it would lose its score for good) or a graded export whose attempts make no valid score stops it with nothing touched, and the window shows the reason instead of the app. A damaged `.cpd` is skipped: it will never read, and refusing it would refuse every later start. The old tables are copied to `~/.cie_helper/backup-2.x/` (`backup-2.x-2` and so on if taken), and `sittings.csv` is written last, so a run cut short is run again from the start.
- **`config_store.py`** — `ConfigStore` reads `data/syllabus_config.json` (syllabus names + paper type labels); `grading_type_for_paper` resolves a paper_id to its grading path, and `qp_skip_pages` reads `data/paper_page_config.json`. Read-only: both files are edited by hand.
- **`gt_parser.py`** — `GTParser` parses CIE grade threshold PDFs into `GTDocument` / per-option `GradeThreshold`. Three things to know, all covered by `tests/test_gt_parser.py`:
  - **Tables come from ruling lines**, not pdfplumber's `extract_tables()` — CIE draws every border as a thin `LTRect`. Verticals from *different tables on one page* must not be pooled (that sliced `250` into `25`+`0`), and multi-line cells must be read line-by-line or their glyphs interleave.
  - **CID decoding is derived, not transcribed.** These PDFs embed Arial as an Identity-H subset with no ToUnicode *and* the font's own `cmap` stripped, so pdfminer emits `(cid:N)` where N is the raw glyph id. Those ids follow the standard Macintosh TrueType glyph order, whose entries 3–97 are printable ASCII — `_cid_to_char` computes that. The hand-transcribed table it replaced came from one document and silently mistranslated every other syllabus (9701_w25 reported a D boundary of `10` instead of `103`). **Never re-introduce a per-file CID table.**
  - **`GradeThreshold` rejects inverted rows** (a higher grade needing fewer marks) and thresholds above the paper maximum. That is the net under the decoding: a dropped digit produces a plausible-looking boundary, and an inversion is its fingerprint. `_try_parse_options_table` skips rows that fail to construct, so a bad row is lost rather than shown.

### `modules/` — business logic layer
- **`downloader.py`** — `PaperDownloader` streams PDFs from CIEFrank or PapaCambridge, saves to `~/.cie_helper/pdfs/`, appends `PaperRecord` to store. Uses `_DownloadError` (never leaks outside module).
- **`manager.py`** — `PaperManager` handles record deletion (optionally removes local PDFs) and reading a paper's PDFs for the in-app preview; `open_pdf` hands one to the system's own viewer, and only a `.pdf`, because the system runs a script it is handed.
- **`sittings.py`** — the rules for recording, editing and deleting a sitting, over the three score tables (`Book`). A recorded score is a new sitting unless it names an existing one. A graded sitting's score is the sum of its attempt rows; only one with no rows takes a typed total. A question has one row per `(sitting_id, paper_id, question_id)`, and its `timestamp` is the sitting's `done_at`: regrading an old sitting does not make it the latest, and moving a sitting to another day moves its rows. Grading a paper into a sitting drops the rows of questions its mark scheme does not have, so a paper parsed into other parts is not counted twice. Everything is read and validated before the first write, and no row may name a sitting that is not there — nothing could delete it — so a new sitting is written before its rows and a deleted one after them. The callers in `api.py` hold `_write_lock` around each change: every bridge call has its own thread, and two read-modify-writes at once lose one.
- **`mailer.py`** — `GoodNotesMailer` sends QP PDF to GoodNotes import email via SMTP SSL, updates `sent_to_gn` flag on success. Uses `_MailError` (never leaks outside module).
- **`updater.py`** — in-app update check / download / silent install against GitHub releases.
- **`question_pdf.py`** — crops whole questions out of their QPs (vector) and composes them into one PDF, each main question starting a new page. `crops_for_paper(trim=True)` cuts the answer space out, for a model reading the question (practice classification); an export passes `trim=False` and keeps it, since the paper is worked on. Every exported page carries a footer marker in 6pt grey Courier inside the bottom margin — `CIEH <export_id> <paper_id> <Q> i/n` — which is how pages handed back are matched to questions. Takes anything with `paper_id`/`question_id`: the 错题本 export hands it mistake rows, 专项练习 its picks.
- **`exports.py`** — an export's record: lays the questions out through `question_pdf` and snapshots, per paper, the mark scheme parts of the exported questions, the grading type and the topic list into the `ExportManifest`. Handing the paper back reads the snapshot, never the MS cache or the syllabus, which may since have been re-parsed. No mark scheme goes into the blank paper: answers come after grading.
- **`practice.py`** — 专项练习. Expands a session range, finds the component's QPs per session, downloads what is missing, classifies every main question by syllabus topic (one vision call per paper, cached in `~/.cie_helper/.cache/topics/` together with the topic list it was made against), parses the mark schemes it has no parse of, and exports the questions on the chosen topics through `exports`. An MCQ component is refused: the segmenter cannot split those papers into questions. Question ids are `Q`-prefixed (`"Q3"`) like the segmenter's and the mark scheme's, so `"Q3"` matches `"Q3a"`.
- **`profile.py`** + **`tutor.py`** — the tutor notes. `profile` turns `attempts.csv` into per-topic loss rates for one syllabus × component (each question counts only as its latest sitting has it, so a paper done twice does not weigh double), and `weak_topics` picks the three worst for `api.py` to offer as practice; `tutor` keeps `~/.cie_helper/tutor/<subject>_p<N>.md` and the ledger beside it (`.json`), updated after every confirmed run and pruned of the questions a sitting loses — it is deleted, its paper id is corrected, or its paper is parsed into other parts — on a thread of its own. `api.py` serialises those with `_notes_lock`, which is never held together with `_write_lock`: a note rewrite holds it across a model call, and recording a score must not wait for that. **The grading path must never import either** — a grader that has read "keeps losing marks on Equilibria" marks Equilibria harder; `tests/test_tutor.py` fails if `workflow` or `sheet` reaches them. Notes are refiled per question: a confirmed run refiles only the questions it graded, and the paper's other questions keep their filings.
- **`grade_lines.py`** — the trend chart's (总览 → a syllabus) A* / A / B / C lines: each paper's boundaries from its session's grade-threshold PDF (the per-component table `GTParser` reads into `GTDocument.components`), as percentages of the paper's maximum. A component has no published A*; it is taken as halfway between A and full marks. The chart plots `position()` — the score on a grade scale where C/B/A/A* are 1–4 and full marks 5, interpolated inside its band — so the four lines stay flat and a paper's difficulty is factored out. `GradeLines.trend` takes sittings, plots every one, and hands the positions of each paper's first sitting (a second score on the same questions is partly memory), in the order done, to **`progress.py`** — a one-tailed Wilcoxon rank-sum test of the later half against the earlier one (exact up to 10 in the earlier half, normal approximation above) — but only when every paper is one component's, which is what the line under the chart reports. A missing threshold PDF is fetched from CIEFrank, and each session's table is cached in `~/.cie_helper/.cache/gt/`.
- **`question_view.py`** — 看题: one main question beside its mark scheme, as PNGs of the PDFs, with no model involved. The question comes from `question_pdf`; the mark scheme is located from the labels in its table's first column, and cached per paper in `~/.cie_helper/.cache/questions/`. A label on a full-page image cannot be read, so whatever a question might have on an image page is shown in every question it could belong to — a slice too many is visible, a missing part of the answer is not. An MCQ paper is refused, as in `practice`.
- **`marking/`** — the Mark tab's pipeline, split out because these served one flow: `ms_parser` (mark scheme → `PaperConfig`), `mcq_parser`, `page_segmenter` (question regions), `renderer` (page → image clips), `grader` (LLM grading), `sheet` (a grading run), `workflow` (the Mark tab's other decisions). Outside `marking/`, they are imported by `app_web/api.py` and by `downloader` (the renderer's PDFium lock), `exports`, `practice`, `profile`, `question_pdf`, `question_view` and `sittings`.
  - **`page_segmenter` is two-phase**: `scan_document(pdf)` does every PDF-only step and `match_scanned(doc, question_ids)` the rest, so the Mark tab can scan the answer paper *while* the mark scheme is still parsing. `segment_questions_report()` is still the one-shot composition of the two.
  - **A grading run is a `Sheet`**: answer pages in one PDF, each item naming the paper and mark scheme sub-question (`"Q3a"`) it answers. `grade_sheet` grades every item against its own paper's `PaperConfig`, grading type and topic list, so one run can span several papers; results carry `paper_id`, and the results page keys them `"<paper_id>:<question>"`. A whole paper is a sheet of `kind="paper"`. The MS cache stores the grading type the paper was last parsed for (`PaperConfig.paper_type`).
  - **An export handed back** becomes a sheet through `sheet_from_export`: `pages_by_question` reads every page's footer marker and gives an unmarked page (one added in GoodNotes) to the question before it; each main question then expands into its mark scheme parts from the `.cpd` snapshot. The markers are read with `LAParams(all_texts=True)`, because a layered export may wrap each page in a form XObject — the segmenter must not share that setting, which makes it read short words as question numbers. Confirming a hand-back records one sitting of the export (`source` is the `export_id`) and files attempts and mistakes under each question's own paper. An export counts as handed back once a sitting names it, and only then are its answers typeset from the snapshot (`answer_sheet.typeset_answers`).
  - **A score goes into the sitting it was started from only if it is of the same paper or export.** `api._sitting_of` compares the id being confirmed — for a whole paper, the one typed on the results page — with the sitting's `source`; otherwise it is a new sitting. So is a grading that leaves questions missing when the sitting has only a typed total. The same run, or the same MCQ answer paper, confirmed again corrects the sitting it was recorded in (`run.sitting_id`, `a.mcq_sitting`), even under a corrected paper id, which moves the sitting. A run confirmed again writes only the questions it says something new of since it was last recorded (`run.recorded`): the others may have been corrected in the sitting's panel, and stay as they are there. An MCQ score is a sitting with no question rows.
  - **`workflow.py` and `sheet.py` must never import `app_web`.** That constraint is what makes the grading pipeline testable (`tests/test_marking_workflow.py`); keep user-facing strings on the UI side of the boundary.

### Data patterns
- **Result objects** — all operations return typed result objects (`DownloadResult`, `MailResult`, `UpdateCheckResult`, `UpdateDownloadResult`, `UpdateInstallResult`, `DeleteResult`, `PdfResult`) with `success: bool`, `error: str | None`, and operation-specific fields. Exceptions are caught and wrapped — never propagate to the UI layer.
- **Validation at boundaries** — `DownloadRequest`, `MailRequest`, `ScoreEntry`, `QuestionEdit`, `DeleteRequest` are Pydantic models that validate user input at the entry point.
- **CSV as database** — `data.csv`, `sittings.csv`, `attempts.csv` and `mistakes.csv` in `~/.cie_helper/`; no SQL database.
- **`.env`** — SMTP and grader credentials in `~/.cie_helper/.env`, loaded by `MailConfig` / `GraderConfig` through pydantic-settings.
- **Tests never see real data** — `tests/conftest.py` points `USERPROFILE` / `HOME` at a temp directory at module level, not in a fixture: `app_settings` fixes its directories at import time.
- **No package re-exports** — `modules/__init__.py` and `modules/marking/__init__.py` are deliberately empty of imports, so `import modules.marking.page_segmenter` doesn't drag in siblings' heavy deps. `tests/test_modules_import.py` guards this in a subprocess. `core/__init__.py` is empty of imports for the same reason — `from core.models import PaperType` must not pull in `storage` and `settings` to reach an enum.

### Syllabus config
- `data/syllabus_config.json` — JSON array of `{syllabus_id, name, paper_types[]}` entries. Read by the 总览, 下载, 管理, 练习 and 设置 tabs for syllabus/paper-type labels. `frontend/src/lib/papers.ts` picks a subject glyph by **keyword in the name** rather than by code — one entry covers a subject at both IGCSE and A Level, and a new code needs no table edit. **No in-app editor** since the Streamlit admin page was removed — edit the JSON by hand.

## Key conventions

- Uses `from __future__ import annotations` everywhere
- `typing.Literal` for string enum patterns (DownloadSource, Sitting.kind)
- Cross-field validation via `@model_validator(mode="after")`
- Private exception classes (`_DownloadError`, `_MailError`) to encapsulate module internals
- Layering is one-directional: `core ← modules ← app_web ← frontend`. Nothing in `core/` or `modules/` may import `app_web`.
