# Brightspace Context · Engineering handoff
**27 December 2026 · Windows pilot tested, public beta preparation**

## Start here
Follow [AGENTS.md](../AGENTS.md) to confirm the active checkout and branch. The reviewed beta checkpoint is `aa83cd8` on `codex/companion-analytics`. The local Windows build comes from clean revision `c9108fe`. Nothing was pushed or published in this pass.

**Next validation** — prioritize signed-in Apple silicon acceptance. On Windows, check fresh onboarding, startup after reboot and the exact Chrome build paired with the release candidate.

| Read when needed | Purpose |
|---|---|
| [Agent guide](../AGENTS.md) | Scope, Helium workflow, costs, verification and Git |
| [Engineering decisions](DECISIONS.md) | Architecture, tradeoffs, failure modes and safeguards |
| [Product direction](PRODUCT.md) | Audience, UX, pilot evidence and future options |

## Which version is where?
| Surface | Last documented public | Local at handoff |
|---|---|---|
| Chrome | 0.10.0 | unpacked extension 0.10.1.4 with further edits |
| Windows x64 | 0.10.1 | 0.10.1.8 passed isolated installation and upgrade tests. Installed 0.10.1.8 passed cached slide, sign-in recovery and fresh retrieval checks. |
| Apple silicon | 0.10.1.3 preview | shared source advanced, signed-in validation outstanding |

Public numbers are from the [roadmap](ROADMAP.md), not a live store audit. Public versions use major.beta.release, local builds append a revision. The store extension can pair with newer companions but lacks newer extension-side features. Check actual sources and package contents before claiming parity. About three friends used the published Windows pilot for a month with few reported issues.

## What runs where
- **Chrome** — extension/background.js owns signed-in NYU access. Index semesters, courses, nested modules and notes first. Fetch individual files on demand. Newer code supports assignment details and attachments, announcements, automatic catalog sync, login diagnostics and a self-clearing download notice. Keep the extension focused on browsing, search and browser access.
- **Companion** — shared Node.js service on loopback port 47653. Paired extension exchanges catalog and retrieval jobs over local HTTP. Inspect companion/server.js, requests.js and [storage design](ENCRYPTED-STORAGE.md). Keep the encrypted cache local. Plaintext exports require explicit permission and expire after 15 minutes. Optional daily usage reporting defaults off. See [analytics](../analytics/README.md) and [privacy draft](../store/privacy-policy.md). Desktop update checks and tray indicators are in development.
- **MCP** — Codex launches brightspace-context over stdio. mcp/server.js defines tools and mcp/library.js talks to the companion. Prefer bounded text, then page/slide images for visual material. Raw file fallback lets a capable client interpret other formats. Never execute course files. Stop polling on diagnostic.stopPolling. See [document handoff](DOCUMENT-HANDOFF.md). Restart Codex after registration or to reload an existing server.
- **Desktop** — shared dashboard in companion/manage-assets. Windows tray lives in packaging/windows/CompanionTray.cs and macOS menu bar in packaging/macos/CompanionApp.swift. Reuse the shared core. A Tauri 2 shell and centralized desktop controls are planning topics. Defer major UI migration until the design is agreed.

## Last verified checkpoint
**Source checkpoint.** Node 24 syntax and quality checks, 272/272 tests and Git whitespace checks passed before the version-only bump.

**Earlier live Windows checks.** The 29/29 checklist included signed-out recovery, automatic semester sync and visual retrieval. The installed 0.10.1.7 copy was patched directly and tested through a fresh MCP process. Reinstalling the original 0.10.1.7 binary can revert those fixes.

Networking chapter 1 slide 5 exhausted the 192 MiB worker heap. companion/document-worker.js now allows 384 MiB only for PPTX images. PDFs and text stay at 192. Extreme nested group scaling also produced black bands despite incomplete=false. companion/document-image-worker.js uses the tracked `companion/slide-strokes.js` to adjust outlines. Check the actual image, including ordinary decks with intentional thick strokes. The patched 0.10.1.7 retest returned a readable 1536 × 864 PNG in 2.89 s.

**Windows x64 0.10.1.8.** The unsigned local `dist/BrightspaceContext-0.10.1.8-windows-x64-setup.exe` matched its SHA-256 file. The payload inventory covered 4,314 files. Both worker files and the stroke helper matched source. All 19 focused reader tests passed using the packaged modules and bundled Node 22.23.4.

- Clean install, packaged MCP PDF and PowerPoint images, pairing, restart persistence, tray shutdown and uninstall passed.
- Upgrade from 0.10.1.7 passed all eight checks. Setup stopped the tray fixture and worker, kept MCP running, reused the install directory and retained pairing, catalog, encrypted files and queued work. The retained job completed once. Shortcuts and data retention after uninstall passed.
- Both tests used the production payload with separate installer identities, test compression settings and synthetic data. The production EXE was checksum-verified only. Neither test replaced the live app or exercised a real NYU session.

**Installed Windows 0.10.1.8, December 27.** The running companion used the installed runtime. All 4,314 payload files verified against the matching build manifest. A fresh installed MCP process reported 0.10.1.8 and reproduced both inspected 1536 × 864 renders from the encrypted cache without temporary exports. Networking chapter 1 slide 5 rendered in 3.96 s without heap failure or black bands. Several short diagram labels still wrapped midword despite incomplete=false. An ordinary diagram slide rendered in 0.93 s with distinct heavy, fine and dashed lines. These are single repeat timings. Cached reading remained available when the live announcement check returned `needs_login`. Polling stopped as directed.

**Windows sign-in recovery.** After manual NYU sign-in in Chrome, the same announcement query returned a live result without re-pairing. A catalog-only link did not support retrieval. A separate, previously uncached PPTX returned `source=brightspace` through the connected worker. The reader extracted text from slide 1 of the 114-slide deck with the expected SHA-256. A repeat request returned `source=cache` with unchanged document ID, digest, byte count and fetch time. Storage was encrypted and the reader created no temporary export. This checks the active browser session and installed companion. The exact loaded extension revision was not independently verified.

## Verification and release order
1. Use Node 24 in the project root. Run `node --test tests/slide-budget.test.js tests/slide-strokes.test.js tests/document-image.test.js tests/pdf-text.test.js`, then `npm run check`, `npm run quality`, `npm test` and `git diff --check`. Inspect untracked files separately.
2. Finish fresh Windows onboarding, semester sync and startup after reboot on the release pair. Recheck diagram label wrapping. Compare the updated extension with the store version. For future builds check revision availability, run `npm run build:windows` and `npm run package:extension`, then repeat the [release checklist](RELEASE-CHECKLIST.md).
3. Prioritize a real signed-in Apple silicon run with matching sources. Avrea CI packaging alone cannot verify pairing, Keychain, menu behavior, Codex setup or retrieval. Follow [macOS guide](MACOS-INSTALLER.md). Keep private sessions off CI.
4. Reconcile setup site, store instructions, analytics consent and privacy copy with the actual release. Update roadmap.json then run `npm run roadmap`. Recruit pilot feedback before broader launch. Grades, other schools, Linux and remote hosting are outside this beta's immediate scope.

## Low-overhead development workflow
Start short topic-specific chats. Read only relevant files. For requested hands-off work use [Helium instructions](../orchestration/README.md) and Node 24. Give Helium High diagnosis and implementation together when reproducible with sanitized inputs. Never send course data, local logs containing identifiers, credentials or private fixtures. Keep real-document checks local.

- Run `node orchestration/run.mjs begin --context` early and save the session ID. See [meter coverage](../orchestration/README.md#reading-the-meter) for local startup counters, sandbox diagnostics and Gemini reset handling. Set exact read/write lists, synthetic tests and acceptance criteria. Use reviewBudget 0 for routine work and 1 only for a specific independent review.
- Run `node orchestration/run.mjs orchestrate .cache/mission.json` with a new scoped mission. One bounded correction is available. Inspect the lead summary, then `node orchestration/run.mjs review BATCH_ID`. Apply only a verified diff with `node orchestration/run.mjs apply BATCH_ID DIGEST`. Run real integration checks locally.
- End with `node orchestration/run.mjs end SESSION_ID`. Follow the [metering guidance](../AGENTS.md#helium-workflow-when-requested). During the checkpoint and rebuild both sandboxed providers returned null. The same quota queries succeeded with approved access outside the sandbox. A previous run measured 12 Codex five-hour points inside the meter versus 23 across the window. The difference cannot be attributed to startup alone.
