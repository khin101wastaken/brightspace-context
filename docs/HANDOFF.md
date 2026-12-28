# Brightspace Context · Engineering handoff
**27 December 2026 · Windows pilot tested, public beta preparation**

## Start here
Open the local Documents checkout (`%USERPROFILE%\Documents\brightspace sync`). Avoid the obsolete OneDrive copy. Run `git status -sb -uall` and `git log -1 --oneline` before work. At handoff the branch was `codex/companion-analytics`, HEAD `abe21f7`, with 42 modified and 37 untracked files before this note. Much of the project exists only in that working tree. A fresh clone or a diff of tracked files alone misses it. Preserve untracked files and review by feature before staging. Keep private data, .cache, credentials, analytics deployment config and binaries out of Git.

**Recommended first task** — make a reviewed checkpoint of the current working tree. Inventory the new files, run the gates below, and report failures before any further feature work. Confirm scope before publishing anything. Small documentation passes can go straight to a commit. Coordinate large merges, store submissions and releases separately.

## Which version is where?
| Surface | Last documented public | Local at handoff |
|---|---|---|
| Chrome | 0.10.0 | unpacked extension 0.10.1.4 with further edits |
| Windows x64 | 0.10.1 | 0.10.1.7 plus installed reader hotfix |
| Apple silicon | 0.10.1.3 preview | shared source advanced, signed-in validation outstanding |

Public numbers are from the [roadmap](ROADMAP.md), not a live store audit. Public versions use major.beta.release, local builds append a revision. The store extension can pair with newer companions but lacks newer extension-side features. Check actual sources and package contents before claiming parity. About three friends used the published Windows pilot for a month with few reported issues.

## What runs where
- **Chrome** — extension/background.js owns signed-in NYU access. Index semesters, courses, nested modules and notes first. Fetch individual files on demand. Newer code supports assignment details and attachments, announcements, automatic catalog sync, login diagnostics and a self-clearing download notice. Keep the extension focused on browsing, search and browser access.
- **Companion** — shared Node.js service on loopback port 47653. Paired extension exchanges catalog and retrieval jobs over local HTTP. Inspect companion/server.js, requests.js and [storage design](ENCRYPTED-STORAGE.md). Keep the encrypted cache local. Plaintext exports require explicit permission and expire after 15 minutes. Optional daily usage reporting defaults off. See [analytics](../analytics/README.md) and [privacy draft](../store/privacy-policy.md). Desktop update checks and tray indicators are in development.
- **MCP** — Codex launches brightspace-context over stdio. mcp/server.js defines tools and mcp/library.js talks to the companion. Prefer bounded text, then page/slide images for visual material. Raw file fallback lets a capable client interpret other formats. Never execute course files. Stop polling on diagnostic.stopPolling. See [document handoff](DOCUMENT-HANDOFF.md). Restart Codex after registration or to reload an existing server.
- **Desktop** — shared dashboard in companion/manage-assets. Windows tray lives in packaging/windows/CompanionTray.cs and macOS menu bar in packaging/macos/CompanionApp.swift. Reuse the shared core. A Tauri 2 shell and centralized desktop controls are planning topics. Defer major UI migration until the design is agreed.

## Last verified checkpoint
Windows checklist reached 29/29 across manual and automated checks, including signed-out recovery, automatic semester sync and visual retrieval. The existing dist/BrightspaceContext-0.10.1.7-windows-x64-setup.exe **predates the reader fixes**. The installed Windows copy was patched directly and tested through a fresh MCP process. Reinstalling that binary can revert the fix.

Networking chapter 1 slide 5 exhausted the 192 MiB worker heap. companion/document-worker.js now allows 384 MiB only for PPTX images. PDFs and text stay at 192. Extreme nested group scaling also produced black bands despite incomplete=false. companion/document-image-worker.js uses the new **untracked** companion/slide-strokes.js to adjust outlines. Check the actual image, including ordinary decks with intentional thick strokes. The installed retest returned a readable 1536 × 864 PNG in 2.89 s. All 19 focused tests passed. No full-suite or rebuilt-installer pass is implied.

## Verification and release order
1. Use Node 24 in the project root. Run `node --test tests/slide-budget.test.js tests/slide-strokes.test.js tests/document-image.test.js tests/pdf-text.test.js`, then `npm run check`, `npm run quality`, `npm test` and `git diff --check`. Inspect untracked files separately.
2. For the next local build, check revision availability, package with `npm run build:windows` and `npm run package:extension`. Confirm the new helper ships. Test clean install and upgrade with tray running, pairing, Codex restart, login recovery, sync and slide 5 against packaged bits. Follow [release checklist](RELEASE-CHECKLIST.md).
3. Prioritize a real signed-in Apple silicon run with matching sources. Avrea CI packaging alone cannot verify pairing, Keychain, menu behavior, Codex setup or retrieval. Follow [macOS guide](MACOS-INSTALLER.md). Keep private sessions off CI.
4. Reconcile setup site, store instructions, analytics consent and privacy copy with the actual release. Update roadmap.json then run `npm run roadmap`. Recruit pilot feedback before broader launch. Grades, other schools, Linux and remote hosting are outside this beta's immediate scope.

## Low-overhead development workflow
Start short topic-specific chats. Read only relevant files. For requested hands-off work use [Helium instructions](../orchestration/README.md) and Node 24. Give Helium High diagnosis and implementation together when reproducible with sanitized inputs. Never send course data, local logs containing identifiers, credentials or private fixtures. Keep real-document checks local.

- Run `node orchestration/run.mjs begin` early and save the session ID. Set exact read/write lists, synthetic tests and acceptance criteria. Use reviewBudget 0 for routine work and 1 only for a specific independent review.
- Run `node orchestration/run.mjs orchestrate .cache/mission.json` with a new scoped mission. One bounded correction is available. Inspect the lead summary, then `node orchestration/run.mjs review BATCH_ID`. Apply only a verified diff with `node orchestration/run.mjs apply BATCH_ID DIGEST`. Run real integration checks locally.
- Finish with `node orchestration/run.mjs end SESSION_ID`. Report both providers' five-hour and weekly percentage-point deltas. Never add overlapping readings. The meter starts after the first model call. Last task showed 12 Codex points in-run versus 23 across the window, and 5.03 Gemini points in-run. Compare pre-turn and post-turn readings and reset timestamps where available. Label missing baselines and overlapping activity. Improving pre-turn accounting is open work.
