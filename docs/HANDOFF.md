# Brightspace Context · Engineering handoff
**29 December 2026 · Phase 4 isolated Windows preferences and tray**

## Start here
Follow [AGENTS.md](../AGENTS.md) to confirm the active checkout and branch. [PR #4](https://github.com/khin101wastaken/brightspace-context/pull/4) merged into main at `1c96e7a`. Windows checks and macOS preview CI passed on the merge. No release was published. The installed Windows build comes from `c9108fe`.

**Resume on local branch `codex/tauri-desktop`**, created from merged main. Read the [Tauri plan](TAURI-DESKTOP.md). All five B2 screens are locked as visual references. The [desktop preview](../packaging/desktop/README.md) defaults to fixtures. From `packaging/desktop`, `npm run preview:isolated` exercises shared ownership and `npm run preview:chrome` opens a dedicated disposable Chrome demo. Keep the installed companion and Chrome profile intact. Discovery does not cover the installed tray. Production lifecycle integration, native multi-monitor DPI and macOS checks remain open.

**Phase 4 preferences.** The isolated launcher now stores just the background switch per group under `.cache/desktop-preferences`. New groups default to off. The Chrome demo has its own group. The launcher reads the file through the private bridge at startup and acknowledges changes after atomic replacement. The version 0 `keepRunning` format is a synthetic migration fixture. Phase 3 stored nothing. Version 1 holds a boolean `background`. Invalid or future versions disable the control and preserve the original file. The five-launch `npm run test:preferences` run verified migration, restored on and off settings, hidden Close, future-version protection and cleanup. Fresh disposable WebView and companion profiles shared only the test preference file.

**Native tray.** The Phase 3 preview passed a real menu click test with an independent owner. The harness sent the right-click notification to the verified preview callback, read the native popup labels and clicked Open preview and Quit preview. The same hidden window reopened. Quit ended the borrower and the original signed companion survived. On the rebuilt preview, Windows returned `80004005` for the icon bounds lookup and the popup was obscured. Run `npm run test:tray:manual` from the desktop directory in an interactive PowerShell terminal. The guided test reached the hidden window prompt and cleaned up on cancellation. Direct icon selection remains open.

**Legacy discovery fixture.** The Windows `npm run test:discovery` check passed with a disposable mutex and independently owned companion. The guard checks for collisions before and after the signed pipe probe. The listener alone, mutex alone and both together blocked launch. The independent worker retained authenticated access. After release, the first preview acquired ownership and a borrower closed without stopping it. This guard is opt-in for the fixture. The actual installed tray owns its management credential privately. A trusted handoff is still needed for live integration.

**Proposed production default.** Enable background mode for new users of the shipped companion so closing the window after setup keeps Brightspace available to Codex. Keep Quit as the explicit way to stop the owned companion. Preserve saved choices on upgrade and keep Launch at sign-in independent. Verify tray reopening before adopting this default.

**Close and Quit.** With background on, Close hides the original window and keeps its companion reachable. With background off, Close exits. Settings Quit exits with either setting. Only an owning preview stops its companion. The lifecycle tests verify the original signed identity for surviving services and restore hidden test windows via Win32 for cleanup.

**Isolated sync checkpoint.** The staged Chrome worker scanned semester 990001 through the existing companion queue. The disposable Node service verified and saved two courses with nine nested outline entries. Home shows the verified timestamp and counts. Library shows the catalog with up to 100 entries, and Ctrl+K searches the displayed titles. The private launcher bridge accepts only the fixed demo sync, catalog read and registration operations. Chrome held encrypted demo-scoped course records. The scan downloaded no files. Saved outlines survived expiry and Chrome restart within the same companion session. Closing the preview removes the disposable profiles.

**Registration and restart.** Integrations now registers the temporary Codex profile through authenticated management. The disposable Chrome extension, companion and MCP share the staged demo origin. The owner stopped its Node child and launched a fresh process on the same port with the same encrypted vault. Pairing, the saved catalog and the exact registration survived. The isolated Codex CLI listed the enabled server. An MCP SDK client launched the registered command and retrieved the Urban garden field guide through Chrome. The 2,016-byte PDF matched the fixture SHA-256. Page-one text was readable. A repeat request returned the same document from cache with one total file download, zero NYU documents and no plaintext export.

**Checks.** Node 24 syntax and quality, 281 repository tests, 74 desktop tests and the disposable Windows discovery test passed. The preceding build passed two Rust tests, four fixture UI widths, all eight lifecycle cases and the two-window smoke test. The isolated Chrome session passed pairing, Sync now, Library, registration, companion restart, expiry, retained outlines and restored access. The PDF retrieval check belongs to the preceding Phase 3 checkpoint. Live NYU sign-in remains untested. Next, verify the taskbar icon and design authenticated tray handoff before migrating additional controls. Preserve consent and vault state during any production migration.

Tauri comes before remote Mac testing, product demonstrations and more polish on the legacy companion. The second independent pilot is paused. Verify actual auto-launch at the next normal Windows sign-in after reboot.

| Read when needed | Purpose |
|---|---|
| [Tauri desktop](TAURI-DESKTOP.md) | Approved screens, ownership, migration and acceptance |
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
- **Desktop today** — shared dashboard in companion/manage-assets, Windows tray in packaging/windows/CompanionTray.cs and macOS menu bar in packaging/macos/CompanionApp.swift. Keep these available through Tauri migration and rollback testing.

## Last verified checkpoint
**Source checkpoint.** Node 24 syntax and quality checks, 272/272 tests and Git whitespace checks passed before the version-only bump.

**Earlier live Windows checks.** The 29/29 checklist included signed-out recovery, automatic semester sync and visual retrieval. The installed 0.10.1.7 copy was patched directly and tested through a fresh MCP process. Reinstalling the original 0.10.1.7 binary can revert those fixes.

Networking chapter 1 slide 5 exhausted the 192 MiB worker heap. companion/document-worker.js now allows 384 MiB only for PPTX images. PDFs and text stay at 192. Extreme nested group scaling also produced black bands despite incomplete=false. companion/document-image-worker.js uses the tracked `companion/slide-strokes.js` to adjust outlines. Check the actual image, including ordinary decks with intentional thick strokes. The patched 0.10.1.7 retest returned a readable 1536 × 864 PNG in 2.89 s.

**Windows x64 0.10.1.8.** The unsigned local `dist/BrightspaceContext-0.10.1.8-windows-x64-setup.exe` matched its SHA-256 file. The payload inventory covered 4,314 files. Both worker files and the stroke helper matched source. All 19 focused reader tests passed using the packaged modules and bundled Node 22.23.4.

- Clean install, packaged MCP PDF and PowerPoint images, pairing, restart persistence, tray shutdown and uninstall passed.
- Upgrade from 0.10.1.7 passed all eight checks. Setup stopped the tray fixture and worker, kept MCP running, reused the install directory and retained pairing, catalog, encrypted files and queued work. The retained job completed once. Shortcuts and data retention after uninstall passed.
- Both tests used the production payload with separate installer identities, test compression settings and synthetic data. The production EXE was checksum-verified only. Neither test replaced the live app or exercised a real NYU session.

**Installed Windows 0.10.1.8, December 27.** The running companion used the installed runtime. All 4,314 payload files verified against the matching build manifest. A fresh installed MCP process reported 0.10.1.8 and reproduced both inspected 1536 × 864 renders from the encrypted cache without temporary exports. Networking chapter 1 slide 5 rendered in 3.96 s without heap failure or black bands. Several short diagram labels still wrapped midword despite incomplete=false. An ordinary diagram slide rendered in 0.93 s with distinct heavy, fine and dashed lines. These are single repeat timings. Cached reading remained available when the live announcement check returned `needs_login`. Polling stopped as directed.

**Windows sign-in recovery.** After manual NYU sign-in in Chrome, the same announcement query returned a live result without re-pairing. A catalog-only link did not support retrieval. A separate, previously uncached PPTX returned `source=brightspace` through the connected worker. The reader extracted text from slide 1 of the 114-slide deck with the expected SHA-256. A repeat request returned `source=cache` with unchanged document ID, digest, byte count and fetch time. Storage was encrypted and the reader created no temporary export. This checks the active browser session and installed companion. The user's Chrome extensions screenshot subsequently confirmed 0.10.1.4 beta (local) was enabled. The version label alone cannot identify the loaded source bytes.

## Phase 1 acceptance · December 27

- **Windows and Chrome.** The paired browser refreshed all five courses in one semester. A previously uncached notebook arrived through Brightspace. The complete paginated text parsed as notebook JSON without executing any cells. A repeat request used the cache with the same SHA-256 and fetch time. ZIP attachment coverage is synthetic.
- **Packaging.** The old 0.10.1.4 ZIP differed from source in nine files. The regenerated ZIP (SHA-256 `f854b3f954e9565ec49d254d8ed6a66a025870e290ab14c03d5c68d50bd377e5`) contains 38 files matching the 0.10.1.8 payload. Use a new revision for future changed builds. The Windows setup and tray are unsigned. The bundled Node signature verified.
- **Older Chrome.** Extension source at `d766708` matched the archived 0.10.0 JavaScript and manifest after newline normalization. Modern tests assume newer redirect handling and generic files. In an isolated compatibility run, four sync checks and seven legacy retrieval checks passed against current companion code after updating the expected rejection text for inaccessible files. This covers PDF and Office retrieval, not generic notebook support or a live store install.
- **Onboarding.** With an empty isolated profile and the packaged runtime, synthetic pairing, dashboard registration, repeat registration and launching the registered MCP server passed. The per-user startup entry matches the installed tray with `--background`. The last boot predates the install. A real reboot and a first-run walkthrough remain outstanding.
- **Analytics.** Default-off behavior, offline retry and opt-out passed with simulated Windows and macOS platform values. An isolated MCP resource read returned identical PDF bytes during a reporting outage. Local Worker tests cover authorization, rate limits and retention. The consent text and privacy draft describe the reported fields and 90-day retention. Verify deployed settings separately before rollout. No production reports were submitted by the synthetic tests.
- **Gates.** Node 24 syntax and quality checks and 281/281 tests passed.

## Verification and release order
1. Use Node 24 in the project root. Run `node --test tests/slide-budget.test.js tests/slide-strokes.test.js tests/document-image.test.js tests/pdf-text.test.js`, then `npm run check`, `npm run quality`, `npm test` and `git diff --check`. Inspect untracked files separately.
2. Walk through fresh Windows onboarding and confirm launch after reboot on the release pair. Track diagram label wrapping for later. For future builds check revision availability, run `npm run build:windows` and `npm run package:extension`, then repeat the [release checklist](RELEASE-CHECKLIST.md).
3. After the desktop redesign, perform a real signed-in Apple silicon run with matching sources. Avrea CI packaging alone cannot verify pairing, Keychain, menu behavior, Codex setup or retrieval. Follow [macOS guide](MACOS-INSTALLER.md). Keep private sessions off CI.
4. Reconcile setup site, store instructions, analytics consent and privacy copy with the actual release. Update roadmap.json then run `npm run roadmap`. Resume pilot recruitment only when requested. Grades, other schools, Linux and remote hosting are outside this beta's immediate scope.

## Low-overhead development workflow
Start short topic-specific chats. Read only relevant files. For requested hands-off work use [Helium instructions](../orchestration/README.md) and Node 24. Give Helium High diagnosis and implementation together when reproducible with sanitized inputs. Never send course data, local logs containing identifiers, credentials or private fixtures. Keep real-document checks local.

- Run `node orchestration/run.mjs begin --context` early and save the session ID. See [meter coverage](../orchestration/README.md#reading-the-meter) for local startup counters, sandbox diagnostics and Gemini reset handling. Set exact read/write lists, synthetic tests and acceptance criteria. Use reviewBudget 0 for routine work and 1 only for a specific independent review.
- Run `node orchestration/run.mjs orchestrate .cache/mission.json` with a new scoped mission. One bounded correction is available. Inspect the lead summary, then `node orchestration/run.mjs review BATCH_ID`. Apply only a verified diff with `node orchestration/run.mjs apply BATCH_ID DIGEST`. Run real integration checks locally.
- End with `node orchestration/run.mjs end SESSION_ID`. Follow the [metering guidance](../AGENTS.md#helium-workflow-when-requested). During the checkpoint and rebuild both sandboxed providers returned null. The same quota queries succeeded with approved access outside the sandbox. A previous run measured 12 Codex five-hour points inside the meter versus 23 across the window. The difference cannot be attributed to startup alone.
