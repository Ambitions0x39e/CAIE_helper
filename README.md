# CIE Helper

English | [简体中文](README_CN.md)

A desktop app for CIE (Cambridge International) students. It downloads past papers, marks your handwritten answers against the mark scheme with a vision model, and puts together practice sets by topic.

It runs on Windows and on Macs with Apple Silicon. The interface is in Chinese.

## Features

- Download question papers and mark schemes in bulk by syllabus and exam series, and look up grade thresholds.
- Start from the overview (总览): your average and best across complete whole papers, each syllabus's latest, best and average, the practice sets you haven't handed back, and what you did last.
- Keep a record of every attempt (管理 → 作答记录): whole papers, practice sets and redone mistakes. Open one to see where the marks went, correct a score or topic, mark the questions still missing, or delete it. A paper you marked yourself can be entered as a total (记分).
- Have a PDF of your answers marked. Each question is scored mark point by mark point, with a reason for each, and you can adjust any score before saving it.
- Redo the questions you lost marks on. The app collects them as you go, sorts them by paper or topic, and exports them as a PDF.
- Practise by topic. Pick the topics and a range of exam series to get a PDF of the matching questions, then hand it back for marking when you've finished.
- Read any question next to its own part of the mark scheme.
- Pick a syllabus on the overview to follow your scores in each paper against the A\*, A, B and C boundaries, with notes on the mistakes you keep making.

Marking handles both written and multiple-choice papers. Topic practice and the question-by-question view work with written papers only.

## Install

Get the installer from the [latest release](https://github.com/Ambitions0x39e/CAIE_helper/releases/latest).

**Windows**: run the `.exe`. The installer is unsigned, so SmartScreen may stop it. Click **More info**, then **Run anyway**.

**macOS**: open the `.dmg` and drag CIE Helper into Applications. The app is unsigned, so run this once in Terminal before opening it:

```bash
xattr -rd com.apple.quarantine "/Applications/CIE Helper.app"
```

Later versions can be installed from inside the app, under 设置 → 关于 (Settings → About).

## Set up

### Marking

Marking and topic practice need an API key for a model that accepts images. Enter it under 设置 → Grader API.

The default model is `qwen3.6-flash` on Alibaba Cloud. You can create a key in the [Model Studio console](https://bailian.console.aliyun.com/cn-beijing?tab=model#/api-key). To use another provider, change the Base URL and Model; any OpenAI-compatible API works. The provider bills you for usage.

### GoodNotes

The app can email papers straight into GoodNotes. Under 设置 → SMTP / GoodNotes, enter:

- the address and app password of the email account to send from, and its SMTP server
- your GoodNotes import address, found in the GoodNotes settings

## Your data

Papers, scores and mistakes are stored in `~/.cie_helper/` on your computer. So are your API key and email password, as plain text in `.env`.

Marking and topic practice send pages from your answers, the question papers and the mark schemes to the model provider you configured. When you save a marked paper, the app also sends the scores and comments for the questions you lost marks on, which it uses to write the notes on your recurring mistakes.

## Run from source

You need [uv](https://docs.astral.sh/uv/getting-started/installation/), [Node.js](https://nodejs.org/) 24 and [pnpm](https://pnpm.io/installation).

```bash
git clone https://github.com/Ambitions0x39e/CAIE_helper.git
cd CAIE_helper
uv sync
pnpm -C frontend install
pnpm -C frontend build
uv run python -m app_web
```

Run the tests with `uv run pytest`.

## Disclaimer

CIE Helper is an independent project, not affiliated with or endorsed by Cambridge University Press & Assessment. Past papers and mark schemes are the copyright of their owners. Scores given by the model are estimates and can be wrong.
